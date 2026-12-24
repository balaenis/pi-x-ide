// An explicit bind reaches one conversation only when the host authorizes this device.

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type SessionId, sessionOf, until, Workspace } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner,
	type PagePerson,
	person,
	type TestServer,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { IdeControl, SelectionSnapshot } from "../contract.ts";
import { IdeWebSocketServer } from "../generated/ide-server.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const token = "bind-test-token";

let server: TestServer;
let ide: IdeWebSocketServer | undefined;
let lockDir: string | undefined;

beforeEach(async () => {
	server = await testServer({ plugins: [ROOT] }, context);
});

afterEach(async () => {
	delete process.env.PI_X_IDE_LOCK_DIR;
	await ide?.stop();
	ide = undefined;
	if (lockDir !== undefined) await rm(lockDir, { recursive: true, force: true });
	lockDir = undefined;
	await server?.close(context);
});

void it("offers one authorized selection to the bound conversation and nobody else", async () => {
	const maker = await owner(server, context);
	const ben = await person(server, { name: "Ben" }, context);
	const session = await makeSession(maker, false);
	const info = await readInfo(maker, session);
	assert.equal(info.privateWorkspace, true);

	const { main, folder } = await readMain(maker, session);
	await startIde(folder);
	await hold(maker, session, main, async (held) => {
		await held.bind();
		await held.seen("const value = 1;");
		assert.equal(await held.conversationNow(), main);
		await hold(maker, session, "missing-conversation", async (missing) => {
			await assert.rejects(missing.bind(), /not in this session/);
			assert.equal(await missing.selectionNow(), null);
		});
		await held.unbind();
		assert.equal(await held.statusNow("disconnected"), "disconnected");
	});

	await hold(ben, session, main, async (outsider) => {
		await assert.rejects(outsider.bind(), /not let in|may not use this device/);
		assert.equal(await outsider.selectionNow(), null);
	});
});

void it("connects an open session to its only IDE without bind, and stays down after unbind", async () => {
	const maker = await owner(server, context);
	const session = await makeSession(maker, false);
	const { main, folder } = await readMain(maker, session);
	await startIde(folder);
	await hold(maker, session, main, async (held) => {
		await held.seen("const value = 1;");
		assert.equal(await held.statusNow("connected"), "connected");
		assert.equal(ide?.clientCount, 1);
		await held.unbind();
		assert.equal(await held.statusNow("disconnected"), "disconnected");
	});
	await hold(maker, session, main, async (held) => {
		await new Promise((resolve) => setTimeout(resolve, 200));
		assert.equal(await held.statusNow(), "disconnected");
		assert.equal(await held.selectionNow(), null);
		assert.equal(ide?.clientCount, 0);
	});
});

void it("binds a shared session for a member who can use this device, then drops the snapshot when the place moves", async () => {
	const maker = await owner(server, context);
	const session = await makeSession(maker, true);
	const info = await readInfo(maker, session);
	assert.equal(info.privateWorkspace, false);
	const { main, folder } = await readMain(maker, session);
	await startIde(folder);
	await hold(maker, session, main, async (held) => {
		await held.bind();
		await held.seen("const value = 1;");

		const ben = await person(server, { name: "Ben" }, context);
		await grant(maker, session, ben.person, "viewer");
		await hold(ben, session, main, async (member) => {
			await assert.rejects(member.bind(), /may not use this device|not let in/);
			assert.equal(await member.selectionNow(), null);
		});

		await grant(maker, session, ben.person, "none");
		await hold(ben, session, main, async (member) => {
			await assert.rejects(member.bind(), /not let in|not present|may not use this device/);
		});

		await moveMain(maker, session, main);
		await held.empty();
		await assert.rejects(held.bind(), /not on this device/);
		assert.equal(await held.selectionNow(), null);
		assert.equal(await held.statusNow("disconnected"), "disconnected");
	});
});

void it("gives the bound selection only to that session's worker, without text on a later check", async () => {
	const maker = await owner(server, context);
	const session = await makeSession(maker, false);
	const other = await makeSession(maker, false);
	const { main, folder } = await readMain(maker, session);
	await startIde(folder);
	await hold(maker, session, main, async (held) => {
		await held.bind();
		await held.seen("const value = 1;");
		const first = selected(
			await askWorker(session, (snap, ctx) => snap.capture({ conversation: main, person: maker.person }, ctx)),
		);
		assert.ok(first.block.includes("The user selected L10 from"));
		assert.ok(first.block.includes("in vscode:"));
		assert.ok(first.block.includes("const value = 1;"));
		assert.deepEqual(
			await askWorker(session, (snap, ctx) =>
				snap.held({ conversation: main, person: maker.person, generation: first.generation }, ctx),
			),
			{ kind: "held" },
		);

		ide?.broadcast({
			jsonrpc: "2.0",
			method: "selection_changed",
			params: {
				source: "vscode",
				filePath: join(folder, "src", "next.ts"),
				workspaceFolder: folder,
				ranges: [
					{
						text: "const next = 2;",
						selection: { start: { line: 2, character: 0 }, end: { line: 2, character: 15 } },
					},
				],
			},
		});
		await held.seen("const next = 2;");
		const second = selected(
			await askWorker(session, (snap, ctx) => snap.capture({ conversation: main, person: maker.person }, ctx)),
		);
		assert.ok(second.block.includes("The user selected L3 from"));
		assert.ok(second.block.includes("in vscode:"));
		assert.ok(second.block.includes("const next = 2;"));
		assert.equal(second.generation, first.generation);

		ide?.broadcast({
			jsonrpc: "2.0",
			method: "selection_cleared",
			params: { source: "vscode", reason: "no-active-editor" },
		});
		await held.empty();
		assert.deepEqual(
			await askWorker(session, (snap, ctx) => snap.capture({ conversation: main, person: maker.person }, ctx)),
			{
				kind: "empty",
				generation: first.generation,
			},
		);
		assert.deepEqual(
			await askWorker(session, (snap, ctx) =>
				snap.held({ conversation: main, person: maker.person, generation: first.generation }, ctx),
			),
			{ kind: "held" },
		);
		assert.deepEqual(
			await askWorker(session, (snap, ctx) =>
				snap.capture({ conversation: "other-conversation", person: maker.person }, ctx),
			),
			{
				kind: "absent",
			},
		);
		assert.deepEqual(
			await askWorker(other, (snap, ctx) => snap.capture({ conversation: main, person: maker.person }, ctx)),
			{
				kind: "absent",
			},
		);

		await held.unbind();
		assert.deepEqual(
			await askWorker(session, (snap, ctx) => snap.capture({ conversation: main, person: maker.person }, ctx)),
			{
				kind: "absent",
			},
		);
		assert.deepEqual(
			await askWorker(session, (snap, ctx) =>
				snap.held({ conversation: main, person: maker.person, generation: first.generation }, ctx),
			),
			{ kind: "revoked" },
		);

		await held.bind();
		await held.seen("const value = 1;");
		const rebound = selected(
			await askWorker(session, (snap, ctx) => snap.capture({ conversation: main, person: maker.person }, ctx)),
		);
		assert.ok(rebound.block.includes("const value = 1;"));
		assert.ok(rebound.generation > first.generation);
		assert.deepEqual(
			await askWorker(session, (snap, ctx) =>
				snap.held({ conversation: main, person: maker.person, generation: first.generation }, ctx),
			),
			{ kind: "revoked" },
		);
	});

	await server.host.root(
		async (ctx) => {
			await assert.rejects(ctx.get(SelectionSnapshot, {}), /worker only/);
		},
		context,
		{ principal: maker },
	);
});

void it("gives a conversation its pending selection once and marks it sent until the selection changes", async () => {
	const maker = await owner(server, context);
	const session = await makeSession(maker, false);
	const { main, folder } = await readMain(maker, session);
	await startIde(folder);
	await hold(maker, session, main, async (held) => {
		await held.bind();
		await held.seen("const value = 1;");
		assert.equal(await held.attachNow(), "pending");

		const first = selected(
			await askWorker(session, (snap, ctx) => snap.capture({ conversation: main, person: maker.person }, ctx)),
		);
		assert.ok(first.block.includes("const value = 1;"));
		assert.equal(await held.attachNow("sent"), "sent");
		const repeat = await askWorker(session, (snap, ctx) =>
			snap.capture({ conversation: main, person: maker.person }, ctx),
		);
		assert.equal(repeat.kind, "empty");
		assert.equal(repeat.block, undefined);

		ide?.broadcast({
			jsonrpc: "2.0",
			method: "selection_changed",
			params: {
				source: "vscode",
				filePath: join(folder, "src", "next.ts"),
				workspaceFolder: folder,
				ranges: [
					{
						text: "const next = 2;",
						selection: { start: { line: 2, character: 0 }, end: { line: 2, character: 15 } },
					},
				],
			},
		});
		await held.seen("const next = 2;");
		assert.equal(await held.attachNow("pending"), "pending");
		const changed = selected(
			await askWorker(session, (snap, ctx) => snap.capture({ conversation: main, person: maker.person }, ctx)),
		);
		assert.ok(changed.block.includes("const next = 2;"));
		assert.equal(await held.attachNow("sent"), "sent");
	});
});

void it("only returns the author’s own selection in private and shared sessions", async () => {
	const maker = await owner(server, context);
	const ben = await person(server, { name: "Ben" }, context);
	const session = await makeSession(maker, false);
	const shared = await makeSession(maker, true);
	const own = await readMain(maker, session);
	const sharedMain = await readMain(maker, shared);
	await startIde(own.folder);
	await hold(maker, session, own.main, async (held) => {
		await held.bind();
		await held.seen("const value = 1;");
		assert.deepEqual(
			await askWorker(session, (snap, ctx) => snap.capture({ conversation: own.main, person: ben.person }, ctx)),
			{ kind: "absent" },
		);
		assert.deepEqual(
			await askWorker(session, (snap, ctx) =>
				snap.held({ conversation: own.main, person: ben.person, generation: 1 }, ctx),
			),
			{ kind: "revoked" },
		);
	});
	await ide?.stop();
	ide = undefined;
	await startIde(sharedMain.folder);
	await hold(maker, shared, sharedMain.main, async (held) => {
		await held.bind();
		await held.seen("const value = 1;");
		const snapshot = selected(
			await askWorker(shared, (snap, ctx) =>
				snap.capture({ conversation: sharedMain.main, person: maker.person }, ctx),
			),
		);
		assert.ok(snapshot.block.includes("const value = 1;"));
		await grant(maker, shared, ben.person, "editor");
		assert.deepEqual(
			await askWorker(shared, (snap, ctx) => snap.capture({ conversation: sharedMain.main, person: ben.person }, ctx)),
			{ kind: "absent" },
		);
		assert.deepEqual(
			await askWorker(shared, (snap, ctx) =>
				snap.held({ conversation: sharedMain.main, person: ben.person, generation: snapshot.generation }, ctx),
			),
			{ kind: "revoked" },
		);
	});
});

function makeSession(maker: PagePerson, shared: boolean): Promise<SessionId> {
	return server.host.root(
		async (ctx) => {
			const things = await ctx.get(Things, {});
			const pi = await things.pi({}, ctx);
			const made = await makeWorkspace(
				things,
				SessionWorkspace,
				{
					workspace: pi,
					name: shared ? "Shared" : "Private",
					input: { shared },
					by: { kind: "person", person: maker.person },
				},
				ctx,
			);
			return sessionOf(made.workspace);
		},
		context,
		{ principal: maker },
	);
}

function readInfo(maker: PagePerson, session: SessionId): Promise<{ privateWorkspace: boolean | null }> {
	return server.host.root(
		async (ctx) => {
			const workspace = await ctx.get(Workspace, { workspace: session });
			try {
				const info = await until(workspace.info, (value) => value !== undefined, ctx);
				return { privateWorkspace: info.present ? info.private : null };
			} finally {
				workspace.release();
			}
		},
		context,
		{ principal: maker },
	);
}

function readMain(maker: PagePerson, session: SessionId): Promise<{ main: string; folder: string }> {
	return server.host.root(
		async (ctx) => {
			const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(maker) });
			let agent: Awaited<ReturnType<typeof ctx.get<typeof AgentKind.contract>>> | undefined;
			try {
				const answer = await until(access.answer, (value) => value !== undefined, ctx);
				if (answer === null) throw new Error("owner is not let in");
				agent = await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
				const main = await until(agent.main, (value) => value !== undefined && value !== null, ctx);
				const location = await until(agent.location, (value) => value !== undefined && value !== null, ctx);
				if (location === null || main === null) throw new Error("the session has no folder on this device");
				return { main, folder: location.folder };
			} finally {
				agent?.release();
				access.release();
			}
		},
		context,
		{ principal: maker },
	);
}

function moveMain(maker: PagePerson, session: SessionId, main: string): Promise<void> {
	return server.host.root(
		async (ctx) => {
			const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(maker) });
			try {
				const answer = await until(access.answer, (value) => value !== undefined, ctx);
				if (answer === null) throw new Error("owner is not let in");
				const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
				try {
					const move = agent.moveLocation;
					if (move === undefined) throw new Error("moveLocation is not granted");
					await move({ conversation: main as ConversationKey, location: null }, ctx);
				} finally {
					agent.release();
				}
			} finally {
				access.release();
			}
		},
		context,
		{ principal: maker },
	);
}

function grant(
	maker: PagePerson,
	session: SessionId,
	personId: PagePerson["person"],
	role: "editor" | "none" | "viewer",
) {
	return server.host.root(
		async (ctx) => {
			const workspace = await ctx.get(Workspace, { workspace: session });
			try {
				const setRole = workspace.setRole;
				if (setRole === undefined) throw new Error("setRole is not granted");
				await setRole({ party: { kind: "person", person: personId }, role }, ctx);
			} finally {
				workspace.release();
			}
		},
		context,
		{ principal: maker },
	);
}

async function startIde(folder: string) {
	lockDir = await mkdtemp(join(tmpdir(), "pi-x-ide-bind-"));
	ide = new IdeWebSocketServer(token, { name: "Test IDE", ide: "vscode" }, () => ({
		source: "vscode",
		filePath: join(folder, "src", "app.ts"),
		workspaceFolder: folder,
		ranges: [
			{
				text: "const value = 1;",
				selection: { start: { line: 9, character: 0 }, end: { line: 9, character: 16 } },
			},
		],
	}));
	const port = await ide.start();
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
			workspaceFolders: [folder],
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		}),
	);
	process.env.PI_X_IDE_LOCK_DIR = lockDir;
}

type Control = {
	bind(input: Record<string, never>, ctx: object): Promise<null>;
	unbind(input: Record<string, never>, ctx: object): Promise<null>;
	release(): void;
	selection: Parameters<typeof until>[0];
	status: Parameters<typeof until>[0];
	conversation: Parameters<typeof until>[0];
	attach: Parameters<typeof until>[0];
};

type Held = {
	bind(): Promise<unknown>;
	unbind(): Promise<unknown>;
	seen(text: string): Promise<unknown>;
	empty(): Promise<unknown>;
	selectionNow(): Promise<unknown>;
	statusNow(wanted?: string): Promise<unknown>;
	conversationNow(): Promise<unknown>;
	attachNow(wanted?: string): Promise<unknown>;
};

function hold(maker: PagePerson, session: SessionId, conversation: string, run: (held: Held) => Promise<void>) {
	return server.host.root(
		async (ctx) => {
			const held = (await ctx.get(IdeControl, { session, conversation })) as Control;
			try {
				await run({
					bind: () => held.bind({}, ctx),
					unbind: () => held.unbind({}, ctx),
					seen: (text) =>
						until(
							held.selection,
							(value) => (value as { text?: string } | null)?.text === text,
							within("authorized selection", context),
						),
					empty: () => until(held.selection, (value) => value === null, within("cleared selection", context)),
					selectionNow: () => until(held.selection, (value) => value !== undefined, context),
					statusNow: (wanted?: string) =>
						until(
							held.status,
							(value) => (wanted === undefined ? value !== undefined : value === wanted),
							within("IDE status", context),
						),
					conversationNow: () => until(held.conversation, (value) => value !== undefined, context),
					attachNow: (wanted?: string) =>
						until(
							held.attach,
							(value) => (wanted === undefined ? value !== undefined : value === wanted),
							within("IDE attach state", context),
						),
				});
			} finally {
				held.release();
			}
		},
		context,
		{ principal: maker },
	);
}

function selected(value: { kind: string; generation?: number; block?: string }): {
	generation: number;
	block: string;
} {
	assert.equal(value.kind, "selection");
	assert.equal(typeof value.generation, "number");
	assert.ok(typeof value.block === "string");
	return { generation: value.generation ?? 0, block: value.block };
}

function askWorker(
	session: SessionId,
	run: (
		snap: {
			capture(
				input: { conversation: string; person: string },
				ctx: object,
			): Promise<{ kind: string; generation?: number; block?: string }>;
			held(input: { conversation: string; person: string; generation: number }, ctx: object): Promise<{ kind: string }>;
		},
		ctx: object,
	) => Promise<{ kind: string; generation?: number; block?: string }>,
) {
	return server.host.root(
		async (ctx) => {
			const snap = (await ctx.get(SelectionSnapshot, {})) as {
				capture(
					input: { conversation: string; person: string },
					ctx: object,
				): Promise<{ kind: string; generation?: number; block?: string }>;
				held(
					input: { conversation: string; person: string; generation: number },
					ctx: object,
				): Promise<{ kind: string }>;
				release(): void;
			};
			try {
				return await run(snap, ctx);
			} finally {
				snap.release();
			}
		},
		context,
		{ principal: { kind: "worker", session } },
	);
}
