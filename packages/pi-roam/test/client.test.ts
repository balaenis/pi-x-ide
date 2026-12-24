// The Roam adapter discovers a loopback IDE, receives one selection, and clears it.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { IdeWebSocketServer } from "../dist/ide-server.mjs";
import { DirectoryConnections } from "../server/directories.ts";
import { type EditorSelectionSnapshot, listedIde, RoamIdeClient } from "../server/ide-client.ts";

const cwd = await realpathTemp();
const token = "roam-client-test-token";
const snapshot: EditorSelectionSnapshot = {
	source: "vscode",
	filePath: join(cwd, "src", "app.ts"),
	workspaceFolder: cwd,
	ranges: [
		{ text: "const value = 1;", selection: { start: { line: 9, character: 0 }, end: { line: 9, character: 16 } } },
	],
};

let server: IdeWebSocketServer | undefined;
let extra: IdeWebSocketServer | undefined;
let lockDir: string | undefined;
let client: RoamIdeClient | undefined;

afterEach(async () => {
	client?.disconnect();
	await server?.stop();
	await extra?.stop();
	if (lockDir !== undefined) await rm(lockDir, { recursive: true, force: true });
	server = undefined;
	extra = undefined;
	client = undefined;
});

void it("has no selection before connect, then receives and clears one", async () => {
	lockDir = await mkdtemp(join(tmpdir(), "pi-x-ide-locks-"));
	server = new IdeWebSocketServer(token, { name: "Test IDE", ide: "vscode" }, () => snapshot);
	const port = await server.start();
	await writeFile(
		join(lockDir, "vscode.lock"),
		JSON.stringify({
			version: 1,
			ide: "vscode",
			name: "Test IDE",
			transport: "ws",
			host: "127.0.0.1",
			port,
			authToken: token,
			workspaceFolders: [cwd],
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		}),
	);

	client = new RoamIdeClient({ cwd, lockDir });
	assert.equal(client.selection, undefined);

	const received = waitFor(client, (value) => value?.ranges[0]?.text === "const value = 1;");
	const candidate = await client.connect();
	assert.equal(candidate?.lock.port, port);
	assert.equal((await received)?.filePath, snapshot.filePath);

	const cleared = waitFor(client, (value) => value === undefined);
	server.broadcast({
		jsonrpc: "2.0",
		method: "selection_cleared",
		params: { source: "vscode", reason: "no-active-editor" },
	});
	assert.equal(await cleared, undefined);
	assert.equal(client.intent, "selection_cleared");
	assert.equal(client.status, "connected");
	assert.equal(client.block, undefined);
});

void it("attaches a selection once per change until it is cleared or replaced", async () => {
	lockDir = await mkdtemp(join(tmpdir(), "pi-x-ide-locks-"));
	server = new IdeWebSocketServer(token, { name: "Test IDE", ide: "vscode" }, () => snapshot);
	const port = await server.start();
	await writeLock(lockDir, "vscode.lock", port, cwd);
	client = new RoamIdeClient({ cwd, lockDir });
	const first = waitFor(client, (value) => value?.ranges[0]?.text === "const value = 1;");
	await client.connect();
	await first;
	assert.equal(client.attachState("session-1", "main"), "pending");
	assert.equal(client.takeSelection("session-1", "main"), true);
	assert.equal(client.attachState("session-1", "main"), "sent");
	assert.equal(client.takeSelection("session-1", "main"), false);
	assert.equal(client.attachState("session-1", "other"), "pending");

	// An identical notification is the same selection; it stays sent.
	const same = waitFor(client, (value) => value?.ranges[0]?.text === "const value = 1;");
	server.broadcast({ jsonrpc: "2.0", method: "selection_changed", params: snapshot });
	await same;
	assert.equal(client.attachState("session-1", "main"), "sent");

	const changed = {
		...snapshot,
		ranges: [
			{
				text: "const next = 2;",
				selection: { start: { line: 2, character: 0 }, end: { line: 2, character: 15 } },
			},
		],
	};
	const next = waitFor(client, (value) => value?.ranges[0]?.text === "const next = 2;");
	server.broadcast({ jsonrpc: "2.0", method: "selection_changed", params: changed });
	await next;
	assert.equal(client.attachState("session-1", "main"), "pending");
	assert.equal(client.attachState("session-1", "other"), "pending");
	assert.equal(client.takeSelection("session-1", "main"), true);
	assert.equal(client.attachState("session-1", "main"), "sent");

	const cleared = waitFor(client, (value) => value === undefined);
	server.broadcast({
		jsonrpc: "2.0",
		method: "selection_cleared",
		params: { source: "vscode", reason: "no-active-editor" },
	});
	await cleared;
	assert.equal(client.attachState("session-1", "main"), "idle");
	assert.equal(client.takeSelection("session-1", "main"), false);

	const again = waitFor(client, (value) => value?.ranges[0]?.text === "const value = 1;");
	server.broadcast({ jsonrpc: "2.0", method: "selection_changed", params: snapshot });
	await again;
	assert.equal(client.attachState("session-1", "main"), "pending");
	assert.equal(client.takeSelection("session-1", "main"), true);
	assert.equal(client.attachState("session-1", "main"), "sent");
});

void it("reports a choice without opening either socket when automatic discovery finds two IDEs", async () => {
	lockDir = await mkdtemp(join(tmpdir(), "pi-x-ide-locks-"));
	server = new IdeWebSocketServer(token, { name: "First", ide: "vscode" });
	extra = new IdeWebSocketServer(token, { name: "Second", ide: "zed" });
	await writeLock(lockDir, "vscode.lock", await server.start(), cwd);
	await writeLock(lockDir, "zed.lock", await extra.start(), cwd);
	const pool = new DirectoryConnections();
	const view = pool.view(() => undefined);
	const previous = process.env.PI_X_IDE_LOCK_DIR;
	process.env.PI_X_IDE_LOCK_DIR = lockDir;
	try {
		view.follow({ kind: "person", person: ids.person("alex"), name: "Alex" }, { machine: "local", folder: cwd });
		await view.ensure();
		assert.equal(view.client?.status, "choose");
		assert.equal(server.clientCount + extra.clientCount, 0);
	} finally {
		view.release();
		pool.close();
		if (previous === undefined) delete process.env.PI_X_IDE_LOCK_DIR;
		else process.env.PI_X_IDE_LOCK_DIR = previous;
	}
});

void it("does not connect to an unrelated workspace, two equal matches, or a remote host", async () => {
	lockDir = await mkdtemp(join(tmpdir(), "pi-x-ide-locks-"));
	server = new IdeWebSocketServer(token, { name: "Other", ide: "vscode" });
	const port = await server.start();
	await writeLock(lockDir, "other.lock", port, join(cwd, "..", "unrelated-workspace"));
	client = new RoamIdeClient({ cwd, lockDir });
	assert.equal(await client.connect(), undefined);
	assert.equal(client.status, "disconnected");
	assert.equal(server.clientCount, 0);

	extra = new IdeWebSocketServer(token, { name: "Same", ide: "zed" });
	const otherPort = await extra.start();
	await writeLock(lockDir, "zed.lock", otherPort, cwd);
	await writeLock(lockDir, "vscode.lock", port, cwd);
	assert.equal(await client.connect(), undefined);
	assert.equal(client.status, "choose");
	assert.equal(server.clientCount, 0);
	assert.equal(extra.clientCount, 0);

	await rm(join(lockDir, "zed.lock"));
	await writeLock(lockDir, "remote.lock", port, cwd, "192.0.2.1");
	await rm(join(lockDir, "vscode.lock"));
	assert.equal(await client.connect(), undefined);
	assert.equal(client.status, "disconnected");
	assert.equal(server.clientCount, 0);

	const closed = server.port;
	await server.stop();
	server = undefined;
	await writeLock(lockDir, "closed.lock", closed, cwd);
	await rm(join(lockDir, "remote.lock"));
	assert.equal(await client.connect(), undefined);
	assert.equal(client.status, "disconnected");
	assert.equal(client.selection, undefined);
});

void it("clears the snapshot when the IDE socket closes", async () => {
	lockDir = await mkdtemp(join(tmpdir(), "pi-x-ide-locks-"));
	server = new IdeWebSocketServer(token, { name: "Test IDE", ide: "vscode" }, () => snapshot);
	const port = await server.start();
	await writeLock(lockDir, "vscode.lock", port, cwd);
	client = new RoamIdeClient({ cwd, lockDir });
	const received = waitFor(client, (value) => value?.ranges[0]?.text === "const value = 1;");
	await client.connect();
	await received;
	const lost = waitFor(client, (value) => value === undefined);
	await server.stop();
	server = undefined;
	assert.equal(await lost, undefined);
	assert.equal(client.status, "disconnected");
	assert.equal(client.block, undefined);
});

void it("keeps the notification text and ignores a late event from the previous socket", async () => {
	await mkdir(join(cwd, "src"), { recursive: true });
	await writeFile(join(cwd, "src", "app.ts"), "disk text that must not be read");
	lockDir = await mkdtemp(join(tmpdir(), "pi-x-ide-locks-"));
	server = new IdeWebSocketServer(token, { name: "First", ide: "vscode" }, () => snapshot);
	extra = new IdeWebSocketServer(token, { name: "Second", ide: "zed" }, () => ({
		...snapshot,
		ranges: [
			{
				text: "second snapshot",
				selection: { start: { line: 2, character: 0 }, end: { line: 4, character: 3 } },
			},
		],
	}));
	const firstPort = await server.start();
	const secondPort = await extra.start();
	await writeLock(lockDir, "vscode.lock", firstPort, cwd);
	client = new RoamIdeClient({ cwd, lockDir });
	const first = waitFor(client, (value) => value?.ranges[0]?.text === "const value = 1;");
	await client.connect();
	await first;
	assert.equal(client.intent, "selection_changed");
	assert.deepEqual(client.captured, {
		path: "src/app.ts",
		text: "const value = 1;",
		lines: 1,
		rangeLabel: "L10",
	});

	server.broadcast({
		jsonrpc: "2.0",
		method: "at_mentioned",
		params: { ...snapshot, rangeText: "const value = 1;" },
	});
	const mentioned = waitFor(client, () => client?.intent === "at_mentioned");
	await mentioned;
	assert.equal(client.captured?.text, "const value = 1;");

	await rm(join(lockDir, "vscode.lock"));
	await writeLock(lockDir, "zed.lock", secondPort, cwd);
	const second = waitFor(client, (value) => value?.ranges[0]?.text === "second snapshot");
	await client.connect();
	await second;
	assert.deepEqual(client.captured, {
		path: "src/app.ts",
		text: "second snapshot",
		lines: 3,
		rangeLabel: "L3-L5",
	});
	let late = false;
	const stop = client.onSelection(() => {
		late = true;
	});
	server.broadcast({
		jsonrpc: "2.0",
		method: "selection_changed",
		params: {
			...snapshot,
			ranges: [{ text: "stale", selection: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } } }],
		},
	});
	await new Promise((resolve) => setTimeout(resolve, 50));
	stop();
	assert.equal(late, false);
	assert.equal(client.captured?.text, "second snapshot");
	assert.equal(client.status, "connected");
});

void it("formats the model block with the real IDE source and the CLI text for every selection shape", async () => {
	let current: EditorSelectionSnapshot = snapshot;
	lockDir = await mkdtemp(join(tmpdir(), "pi-x-ide-locks-"));
	server = new IdeWebSocketServer(token, { name: "Test IDE", ide: "vscode" }, () => current);
	const port = await server.start();
	await writeLock(lockDir, "vscode.lock", port, cwd);
	client = new RoamIdeClient({ cwd, lockDir });
	const first = waitFor(client, (value) => value?.ranges[0]?.text === "const value = 1;");
	await client.connect();
	await first;
	const open = "<system-reminder><selected-context>\n";
	const end = "</selected-context></system-reminder>\n\n";
	assert.equal(
		client.block,
		`${open}The user selected L10 from \`${snapshot.filePath}\` in vscode:\n\`\`\`\nconst value = 1;\n\`\`\`\nThis may or may not be relevant.\n${end}`,
	);

	// An open file without a selection names the file instead of an empty L1 selection.
	current = { ...snapshot, ranges: [] };
	const opened = waitFor(client, (value) => value?.ranges.length === 0);
	server.broadcast({ jsonrpc: "2.0", method: "selection_changed", params: current });
	await opened;
	assert.deepEqual(client.captured, {
		path: "src/app.ts",
		text: "",
		lines: 0,
		rangeLabel: "",
	});
	assert.equal(
		client.block,
		`${open}The user currently has \`${snapshot.filePath}\` open in vscode. This may or may not be relevant.\n${end}`,
	);

	// Multiple ranges render one section each, with the IDE that sent them.
	current = {
		...snapshot,
		source: "zed",
		ranges: [
			{ text: "first range", selection: { start: { line: 2, character: 0 }, end: { line: 4, character: 3 } } },
			{ text: "second range", selection: { start: { line: 6, character: 0 }, end: { line: 6, character: 5 } } },
		],
	};
	const sections = waitFor(client, (value) => value?.ranges[0]?.text === "first range");
	server.broadcast({ jsonrpc: "2.0", method: "selection_changed", params: current });
	await sections;
	assert.deepEqual(client.captured, {
		path: "src/app.ts",
		text: "first range\nsecond range",
		lines: 4,
		rangeLabel: "L3-L5,L7",
	});
	assert.equal(
		client.block,
		`${open}Selection 1 L3-L5 from \`${snapshot.filePath}\` in zed:\n\`\`\`\nfirst range\n\`\`\`\nSelection 2 L7 from \`${snapshot.filePath}\` in zed:\n\`\`\`\nsecond range\n\`\`\`\nThis may or may not be relevant.\n${end}`,
	);

	// Preserve IDE order in the tooltip, but count a shared line only once.
	current = {
		...snapshot,
		ranges: [
			{ text: "later", selection: { start: { line: 4, character: 5 }, end: { line: 4, character: 10 } } },
			{ text: "earlier", selection: { start: { line: 2, character: 0 }, end: { line: 4, character: 3 } } },
		],
	};
	const sharedLine = waitFor(client, (value) => value?.ranges[0]?.text === "later");
	server.broadcast({ jsonrpc: "2.0", method: "selection_changed", params: current });
	await sharedLine;
	assert.equal(client.captured?.lines, 3);
	assert.equal(client.captured?.rangeLabel, "L5,L3-L5");

	// Text past the shared budget is cut and says so.
	current = {
		...snapshot,
		source: "nvim",
		ranges: [
			{
				text: "x".repeat(24_001),
				selection: { start: { line: 0, character: 0 }, end: { line: 0, character: 24_001 } },
			},
		],
	};
	const cut = waitFor(client, (value) => value?.ranges[0]?.text.length === 24_001);
	server.broadcast({ jsonrpc: "2.0", method: "selection_changed", params: current });
	await cut;
	assert.equal(
		client.block,
		`${open}The user selected L1 from \`${snapshot.filePath}\` in nvim:\n\`\`\`\n${"x".repeat(24_000)}\n\`\`\`\nThis may or may not be relevant.\n[Selection text truncated to keep the prompt size bounded.]\n${end}`,
	);
});

void it("lists both matches without the token and connects the chosen id", async () => {
	lockDir = await mkdtemp(join(tmpdir(), "pi-x-ide-locks-"));
	server = new IdeWebSocketServer(token, { name: "First", ide: "vscode" }, () => snapshot);
	extra = new IdeWebSocketServer(token, { name: "Second", ide: "zed" }, () => snapshot);
	const firstPort = await server.start();
	const secondPort = await extra.start();
	await writeLock(lockDir, "vscode.lock", firstPort, cwd, "127.0.0.1", "vscode", "First");
	await writeLock(lockDir, "zed.lock", secondPort, cwd, "127.0.0.1", "zed", "Second");
	client = new RoamIdeClient({ cwd, lockDir });
	const rows = (await client.matches()).map(listedIde);
	assert.equal(rows.length, 2);
	const listed = JSON.stringify(rows);
	assert.equal(listed.includes(token), false);
	assert.equal(listed.includes("127.0.0.1"), false);
	assert.equal(listed.includes(String(firstPort)), false);
	assert.equal(listed.includes(String(secondPort)), false);
	assert.equal(
		rows.some((row) => row.name === "Second"),
		true,
	);
	const chosen = rows.find((row) => row.name === "Second");
	assert.ok(chosen);
	const seen = waitFor(client, (value) => value?.ranges[0]?.text === "const value = 1;");
	await client.connect(chosen.id);
	await seen;
	assert.equal(client.connectedId, chosen.id);
	assert.equal(server.clientCount, 0);
	assert.equal(extra.clientCount, 1);
});

function waitFor(
	ide: RoamIdeClient,
	done: (selection: EditorSelectionSnapshot | undefined) => boolean,
): Promise<EditorSelectionSnapshot | undefined> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			stop();
			reject(new Error("timed out waiting for an IDE selection"));
		}, 5_000);
		const stop = ide.onSelection((selection) => {
			if (!done(selection)) return;
			clearTimeout(timer);
			stop();
			resolve(selection);
		});
	});
}

async function realpathTemp(): Promise<string> {
	const { realpath } = await import("node:fs/promises");
	return realpath(await mkdtemp(join(tmpdir(), "pi-x-ide-cwd-")));
}

function writeLock(
	dir: string,
	name: string,
	port: number,
	folder: string,
	host = "127.0.0.1",
	ide = "vscode",
	ideName = "Test IDE",
): Promise<void> {
	return writeFile(
		join(dir, name),
		JSON.stringify({
			version: 1,
			ide,
			name: ideName,
			transport: "ws",
			host,
			port,
			authToken: token,
			workspaceFolders: [folder],
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		}),
	);
}
