// A project start screen can list and preview a local IDE before a session exists.
// The server uses the project's own default folder. It does not discover IDEs until that place is known.

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	type SessionId,
	ThingsList,
	until,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner,
	type PagePerson,
	person,
	type TestServer,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { IdeControl, ProjectIdeControl } from "../contract.ts";
import { IdeWebSocketServer } from "../generated/ide-server.mjs";
import { makeProject, projectFolder } from "./project.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const token = "preconnect-test-token";
const secretRoot = "pi-x-ide-secret-root";
const selectionText = "const value = 1;";

let server: TestServer;
let ides: IdeWebSocketServer[] = [];
let lockDir: string | undefined;
const folders: string[] = [];

beforeEach(async () => {
	server = await testServer({ plugins: [ROOT] }, context);
});

afterEach(async () => {
	delete process.env.PI_X_IDE_LOCK_DIR;
	await Promise.all(ides.map((ide) => ide.stop()));
	ides = [];
	if (lockDir !== undefined) await rm(lockDir, { recursive: true, force: true });
	lockDir = undefined;
	await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
	await server?.close(context);
});

void it("lists only the IDE that matches the project default folder, and the session control cannot", async () => {
	const maker = await owner(server, context);
	const folder = await tempFolder();
	const project = await makeProject(maker, server, folder);
	const placed = await projectFolder(maker, server, project);
	const { match } = await startIdes([
		{ name: "Match", file: "match.lock", folders: [placed, join(placed, secretRoot)] },
		{ name: "Other", file: "other.lock", folders: [join(placed, "..", "unrelated-workspace")] },
	]);
	await hold(maker, project, "draft-a", async (held) => {
		await held.seen("src/app.ts");
		const rows = await held.list();
		assert.deepEqual(
			rows.map((row) => row.name),
			["Match"],
		);
		assert.deepEqual(Object.keys(rows[0] ?? {}).sort(), ["connected", "id", "name", "pid", "workspaces"]);
		const listed = JSON.stringify(rows);
		assert.equal(listed.includes(token), false);
		assert.equal(listed.includes(secretRoot), false);
		assert.equal(listed.includes(String(match.port)), false);
		assert.equal(listed.includes("127.0.0.1"), false);
		assert.equal(rows[0]?.connected, true);
		assert.equal(match.clientCount, 1);
		assert.equal(await held.statusNow("connected"), "connected");
	});

	await server.host.root(
		async (ctx) => {
			const held = await ctx.get(IdeControl, {
				session: project as unknown as SessionId,
				conversation: "missing-conversation",
			});
			try {
				await assert.rejects(held.list({}, ctx), /not in this session|not let in|not present|not on this device/);
			} finally {
				held.release();
			}
		},
		context,
		{ principal: maker },
	);
});

void it("refuses a project place that has no local folder default before it discovers an IDE", async () => {
	const maker = await owner(server, context);
	const ben = await person(server, { name: "Ben" }, context);
	const pi = await piWorkspace(maker);
	await hold(maker, pi, "draft-a", async (held) => {
		await assert.rejects(held.list(), /not a project/);
	});

	const folder = await tempFolder();
	const inherited = await tempFolder();
	await setPiFolder(maker, inherited);
	const project = await makeProject(maker, server, folder);
	const placed = await projectFolder(maker, server, project);
	const { match } = await startIdes([
		{ name: "Inherited", file: "inherited.lock", folders: [inherited, join(inherited, secretRoot)] },
		{ name: "Project", file: "project.lock", folders: [placed] },
	]);
	await grant(maker, project, ben.person, "editor");
	await denyDefaults(maker, project, ben.person);
	await hold(ben, project, "draft-a", async (held) => {
		try {
			const rows = await held.list();
			assert.equal(
				rows.some((row) => row.name === "Inherited"),
				false,
			);
			assert.equal(JSON.stringify(rows).includes(secretRoot), false);
		} catch (error) {
			assert.match(String(error), /no folder default|not present|not let in|may not use/);
			assert.equal(String(error).includes(secretRoot), false);
		}
		assert.equal(match.clientCount, 0);
	});

	await setProjectLocation(maker, project, null);
	await hold(maker, project, "draft-b", async (held) => {
		await assert.rejects(held.list(), /not a local folder/);
		assert.equal(match.clientCount, 0);
	});

	await hold(ben, project, "draft-c", async (held) => {
		await assert.rejects(held.list(), /not present|not let in|not a local folder|no folder default/);
	});

	const visible = await tempFolder();
	const second = await makeProject(maker, server, visible);
	const secondPlaced = await projectFolder(maker, server, second);
	await startIdes([{ name: "Visible", file: "visible.lock", folders: [secondPlaced, join(secondPlaced, secretRoot)] }]);
	const outsider = await person(server, { name: "Cara" }, context);
	await hold(outsider, second, "draft-a", async (held) => {
		await assert.rejects(held.list(), /not present|nothing given here/);
		assert.equal(String(await held.list().catch((error: unknown) => error)).includes(secretRoot), false);
	});
	await grant(maker, second, outsider.person, "viewer");
	await hold(outsider, second, "draft-b", async (held) => {
		await assert.rejects(held.list(), /may not use this device/);
	});
	assert.equal(
		ides.every((ide) => ide.clientCount === 0),
		true,
	);
});

void it("connects the only matching IDE when the project page opens", async () => {
	const maker = await owner(server, context);
	const folder = await tempFolder();
	const project = await makeProject(maker, server, folder);
	const placed = await projectFolder(maker, server, project);
	const started = await startIdes([{ name: "Match", file: "match.lock", folders: [placed] }]);
	await hold(maker, project, "draft-auto", async (held) => {
		await held.seen("src/app.ts");
		assert.equal(await held.statusNow("connected"), "connected");
		assert.equal(started.match.clientCount, 1);
		const rows = await held.list();
		assert.equal(rows[0]?.connected, true);
		assert.equal(JSON.stringify(rows).includes(token), false);
	});
	assert.equal(started.match.clientCount, 1);
});

void it("does not guess between two IDEs, and does not reconnect after an explicit disconnect", async () => {
	const maker = await owner(server, context);
	const folder = await tempFolder();
	const project = await makeProject(maker, server, folder);
	const placed = await projectFolder(maker, server, project);
	const started = await startIdes([
		{ name: "First", file: "first.lock", folders: [placed] },
		{ name: "Second", file: "second.lock", folders: [placed] },
	]);
	assert.ok(started.extra);
	await hold(maker, project, "draft-choose", async (held) => {
		await delay(200);
		assert.equal(await held.statusNow(), "disconnected");
		assert.equal(started.match.clientCount, 0);
		assert.equal(started.extra?.clientCount, 0);
		const rows = await held.list();
		assert.deepEqual(rows.map((row) => row.name).sort(), ["First", "Second"]);
		const first = rows.find((row) => row.name === "First")?.id ?? "";
		await held.connect(first);
		await held.seen("src/app.ts");
		assert.equal(started.match.clientCount, 1);
		assert.equal(started.extra?.clientCount, 0);
		await held.unbind();
		await untilClosed(started.match);
		assert.equal(await held.statusNow("disconnected"), "disconnected");
	});
	await hold(maker, project, "draft-again", async (held) => {
		await delay(200);
		assert.equal(await held.statusNow(), "disconnected");
		assert.equal(started.match.clientCount, 0);
		await hold(maker, project, "draft-other-page", async (other) => {
			await delay(100);
			assert.equal(await other.statusNow(), "disconnected");
			assert.equal(started.match.clientCount, 0);
		});
		const id = (await held.list()).find((row) => row.name === "First")?.id ?? "";
		await held.connect(id);
		await held.seen("src/app.ts");
		assert.equal(started.match.clientCount, 1);
	});
});

void it("previews a chosen IDE without selection text, then clears and disconnects", async () => {
	const maker = await owner(server, context);
	const folder = await tempFolder();
	const otherFolder = await tempFolder();
	const project = await makeProject(maker, server, folder);
	const other = await makeProject(maker, server, otherFolder);
	const placed = await projectFolder(maker, server, project);
	const otherPlaced = await projectFolder(maker, server, other);
	const started = await startIdes([
		{ name: "Match", file: "match.lock", folders: [placed] },
		{ name: "Foreign", file: "foreign.lock", folders: [otherPlaced] },
	]);
	await hold(maker, project, "draft-a", async (held) => {
		const rows = await held.list();
		const id = rows[0]?.id;
		assert.equal(typeof id, "string");
		await held.connect(id ?? "");
		const preview = (await held.seen("src/app.ts")) as {
			path: string;
			startLine: number;
			endLine: number;
			hasSelection: boolean;
		};
		assert.equal(preview.path, "src/app.ts");
		assert.equal(preview.startLine, 10);
		assert.equal(preview.endLine, 10);
		assert.equal(preview.hasSelection, true);
		assert.equal("text" in preview, false);
		assert.equal(JSON.stringify(preview).includes(selectionText), false);
		assert.equal(started.match.clientCount, 1);
		started.match.broadcast({
			jsonrpc: "2.0",
			method: "selection_cleared",
			params: { source: "vscode", reason: "no-active-editor" },
		});
		assert.equal(await held.previewNow(null), null);
		assert.equal(await held.statusNow("connected"), "connected");
		await held.unbind();
		assert.equal(await held.previewNow(null), null);
		assert.equal(await held.statusNow("disconnected"), "disconnected");
		await untilClosed(started.match);
	});

	const foreignId = await hold(maker, other, "draft-a", async (held) => {
		const rows = await held.list();
		return rows[0]?.id ?? "";
	});
	await hold(maker, project, "draft-b", async (held) => {
		await assert.rejects(held.connect(foreignId), /not available/);
		assert.equal(await held.statusNow(), "disconnected");
		assert.equal(await held.previewNow(), null);
		assert.equal(started.match.clientCount, 0);
	});

	await hold(maker, project, "draft-release", async (held) => {
		const id = (await held.list())[0]?.id ?? "";
		await held.connect(id);
		await held.seen("src/app.ts");
	});
	await hold(maker, project, "after-release", async (held) => {
		assert.equal((await held.list())[0]?.connected, true);
		await held.seen("src/app.ts");
		assert.equal(started.match.clientCount, 1);
		await held.unbind();
	});
	await untilClosed(started.match);
});

void it("shares one connection across drafts in the same directory but isolates people and stale events", async () => {
	const maker = await owner(server, context);
	const ben = await person(server, { name: "Ben" }, context);
	const folder = await tempFolder();
	const project = await makeProject(maker, server, folder);
	const placed = await projectFolder(maker, server, project);
	const started = await startIdes([{ name: "Match", file: "match.lock", folders: [placed] }]);
	const id = await hold(maker, project, "draft-a", async (held) => (await held.list())[0]?.id ?? "");

	await server.host.root(
		async (ctx) => {
			const first = (await ctx.get(ProjectIdeControl, { workspace: project, mount: "draft-a" })) as Control;
			const second = (await ctx.get(ProjectIdeControl, { workspace: project, mount: "draft-b" })) as Control;
			try {
				await first.connect({ ide: id }, ctx);
				await until(
					first.preview,
					(value) => (value as { path?: string } | null)?.path === "src/app.ts",
					within("first preview", context),
				);

				const rows = await second.list({}, ctx);
				assert.equal(rows.find((row) => row.id === id)?.connected, true);
				await until(second.preview, (v) => v != null, within("shared preview", context));
				await second.connect({ ide: id }, ctx);
				assert.equal(started.match.clientCount, 1);
				await first.unbind({}, ctx);
				await until(second.status, (v) => v === "disconnected", within("shared disconnect", context));
			} finally {
				first.release();
				second.release();
			}
		},
		context,
		{ principal: maker },
	);

	await grant(maker, project, ben.person, "editor");
	await hold(ben, project, "draft-a", async (held) => {
		await held.connect(id);
		assert.equal(((await held.seen("src/app.ts")) as { path: string }).path, "src/app.ts");
	});
	await hold(maker, project, "draft-c", async (held) => {
		await delay(200);
		assert.equal(await held.previewNow(), null);
		assert.equal(await held.statusNow(), "disconnected");
	});

	await hold(ben, project, "draft-b", async (held) => {
		await until(held.folderWatch(), (value) => value === placed, within("project folder", context));
		await held.connect(id);
		await held.seen("src/app.ts");
		await setProjectLocation(maker, project, null);
		assert.equal(await held.previewNow(null), null);
		assert.equal(await held.statusNow("disconnected"), "disconnected");
		await untilClosed(started.match);
	});

	await setProjectLocation(maker, project, placed);
	await hold(ben, project, "draft-c", async (held) => {
		await held.connect(id);
		await held.seen("src/app.ts");
		await grant(maker, project, ben.person, "none");
		await assert.rejects(held.list(), /not present|not let in|may not use|no folder default|nothing given here/);
		assert.equal(await held.previewNow(null), null);
		await untilClosed(started.match);
		started.match.broadcast({
			jsonrpc: "2.0",
			method: "selection_changed",
			params: snapshot(placed),
		});
		await delay(30);
		assert.equal(await held.previewNow(), null);
	});

	await grant(maker, project, ben.person, "editor");
	await hold(ben, project, "draft-d", async (held) => {
		await held.connect(id);
		await held.seen("src/app.ts");
		await held.unbind();
		started.match.broadcast({
			jsonrpc: "2.0",
			method: "selection_changed",
			params: snapshot(placed),
		});
		await delay(30);
		assert.equal(await held.previewNow(), null);
		assert.equal(await held.statusNow(), "disconnected");
	});

	await hold(ben, project, "draft-e", async (held) => {
		await held.connect(id);
		await held.seen("src/app.ts");
		await started.match.stop();
		assert.equal(await held.previewNow(null), null);
		assert.equal(await held.statusNow("disconnected"), "disconnected");
	});
});

void it("switches IDE for all views of one directory and closes the old socket", async () => {
	const maker = await owner(server, context);
	const folder = await tempFolder();
	const project = await makeProject(maker, server, folder);
	const placed = await projectFolder(maker, server, project);
	const { match, extra } = await startIdes([
		{ name: "First", file: "first.lock", folders: [placed] },
		{ name: "Second", file: "second.lock", folders: [placed] },
	]);
	assert.ok(extra);
	await hold(maker, project, "left", async (left) => {
		const rows = await left.list();
		const first = rows.find((row) => row.name === "First")?.id;
		const second = rows.find((row) => row.name === "Second")?.id;
		assert.ok(first && second);
		await hold(maker, project, "right", async (right) => {
			await Promise.all([left.connect(first), right.connect(first)]);
			await left.seen("src/app.ts");
			assert.equal(match.clientCount, 1);
			await right.connect(second);
			await untilClosed(match);
			assert.equal(extra.clientCount, 1);
			assert.equal((await left.list()).find((row) => row.connected)?.id, second);
			await left.unbind();
			await untilClosed(extra);
		});
	});
});

void it("disconnects when only this device's Use is revoked", async () => {
	const maker = await owner(server, context);
	const ben = await person(server, { name: "Ben" }, context);
	const folder = await tempFolder();
	const project = await makeProject(maker, server, folder);
	const placed = await projectFolder(maker, server, project);
	const started = await startIdes([{ name: "Match", file: "match.lock", folders: [placed] }]);
	await grant(maker, project, ben.person, "editor");
	const id = await hold(ben, project, "draft-use", async (held) => (await held.list())[0]?.id ?? "");
	await hold(ben, project, "draft-live", async (held) => {
		await until(held.folderWatch(), (value) => value === placed, within("project folder", context));
		await held.connect(id);
		await held.seen("src/app.ts");
		await limitDevice(maker, project, ben.person);
		assert.equal(await held.previewNow(null), null);
		assert.equal(await held.statusNow("disconnected"), "disconnected");
		await untilClosed(started.match);
		await assert.rejects(held.list(), /may not use/);
	});
	assert.equal(await projectFolder(maker, server, project), placed);
	assert.equal(await present(ben, project), true);
});

void it("drops a connect that is still opening when the project folder changes", async () => {
	const maker = await owner(server, context);
	const folder = await tempFolder();
	const project = await makeProject(maker, server, folder);
	const placed = await projectFolder(maker, server, project);
	const hung = await hangingServer();
	lockDir ??= await mkdtemp(join(tmpdir(), "pi-x-ide-preconnect-"));
	process.env.PI_X_IDE_LOCK_DIR = lockDir;
	await writeFile(
		join(lockDir, "hang.lock"),
		JSON.stringify({
			version: 1,
			ide: "vscode",
			name: "Hang",
			transport: "ws",
			host: "127.0.0.1",
			port: hung.port,
			authToken: token,
			workspaceFolders: [placed],
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		}),
	);
	try {
		const id = await hold(maker, project, "draft-id", async (held) => (await held.list())[0]?.id ?? "");
		await hold(maker, project, "draft-open", async (held) => {
			await until(held.folderWatch(), (value) => value === placed, within("project folder", context));
			let opened = false;
			const pending = held.connect(id).then(
				() => {
					opened = true;
				},
				() => {
					opened = true;
				},
			);
			for (let attempt = 0; attempt < 200 && hung.sockets.length === 0; attempt += 1) await delay(10);
			assert.equal(hung.sockets.length > 0, true);
			assert.equal(opened, false);
			await setProjectLocation(maker, project, null);
			const settled = await Promise.race([
				pending.then(
					() => "done",
					() => "failed",
				),
				delay(1500).then(() => "pending"),
			]);
			assert.notEqual(settled, "pending");
			assert.equal(await held.previewNow(null), null);
			assert.equal(await held.statusNow("disconnected"), "disconnected");
			for (let attempt = 0; attempt < 50 && hung.sockets.some((socket) => !socket.destroyed); attempt += 1) {
				await delay(10);
			}
			assert.equal(
				hung.sockets.every((socket) => socket.destroyed),
				true,
			);
		});
	} finally {
		await hung.close();
	}
});

function tempFolder(): Promise<string> {
	return mkdtemp(join(tmpdir(), "pi-x-ide-project-")).then((folder) => {
		folders.push(folder);
		return folder;
	});
}

function piWorkspace(maker: PagePerson): Promise<WorkspaceId> {
	return server.host.root(
		async (ctx) => {
			const things = await ctx.get(Things, {});
			try {
				return await things.pi({}, ctx);
			} finally {
				things.release();
			}
		},
		context,
		{ principal: maker },
	);
}

function setPiFolder(maker: PagePerson, folder: string): Promise<void> {
	return server.host.root(
		async (ctx) => {
			const things = await ctx.get(Things, {});
			const device = await ctx.get(OneThing, { kind: ThisDevice.name });
			try {
				const pi = await things.pi({}, ctx);
				const list = await ctx.get(ThingsList, { workspace: pi, kind: SessionDefaultsKind.name, from: "here" });
				try {
					// Pi's Session defaults is a kind seed. The list's first frame can arrive before that seed.
					const listed = await until(
						list.list,
						(value) => value?.rows.some((item) => !item.hidden) === true,
						within("Pi session defaults", ctx),
					);
					const row = listed?.rows.find((item) => !item.hidden);
					if (row === undefined) throw new Error("Pi has no defaults");
					const thing = idOf(SessionDefaultsKind, row);
					if (thing === undefined) throw new Error("Pi defaults are not a defaults thing");
					const held = await ctx.get(SessionDefaultsKind.contract, { workspace: pi, thing });
					try {
						const setFields = held.setFields;
						if (setFields === undefined) throw new Error("setFields is not granted");
						await setFields(
							{ location: { kind: "folder", location: { machine: device.thing.value as MachineId, folder } } },
							ctx,
						);
					} finally {
						held.release();
					}
				} finally {
					list.release();
				}
			} finally {
				device.release();
				things.release();
			}
		},
		context,
		{ principal: maker },
	);
}

function setProjectLocation(maker: PagePerson, workspace: WorkspaceId, folder: string | null): Promise<void> {
	return server.host.root(
		async (ctx) => {
			const device = await ctx.get(OneThing, { kind: ThisDevice.name });
			const list = await ctx.get(ThingsList, { workspace, kind: SessionDefaultsKind.name, from: "here" });
			const watched = await list.list.watch(ctx);
			try {
				const row = watched.value.rows.find((item) => item.fixed && !item.hidden);
				if (row === undefined) throw new Error("the project has no defaults row");
				const thing = idOf(SessionDefaultsKind, row);
				if (thing === undefined) throw new Error("the defaults row is not a defaults thing");
				const held = await ctx.get(SessionDefaultsKind.contract, { workspace, thing });
				try {
					const setFields = held.setFields;
					if (setFields === undefined) throw new Error("setFields is not granted");
					await setFields(
						{
							location:
								folder === null
									? null
									: { kind: "folder", location: { machine: device.thing.value as MachineId, folder } },
						},
						ctx,
					);
				} finally {
					held.release();
				}
			} finally {
				await watched.stop();
				list.release();
				device.release();
			}
		},
		context,
		{ principal: maker },
	);
}

/**
 * Blocks This device for one person at the project.
 * A viewer role on the device does not remove Use while the project role is editor.
 * Role `none` on the device does. The project membership and folder stay.
 */
function limitDevice(maker: PagePerson, workspace: WorkspaceId, personId: PagePerson["person"]) {
	return server.host.root(
		async (ctx) => {
			const device = await ctx.get(OneThing, { kind: ThisDevice.name });
			const held = await ctx.get(Workspace, { workspace });
			try {
				const setRole = held.setRole;
				if (setRole === undefined) throw new Error("setRole is not granted");
				await setRole({ party: { kind: "person", person: personId }, role: "none", thing: device.thing.value }, ctx);
			} finally {
				held.release();
				device.release();
			}
		},
		context,
		{ principal: maker },
	);
}

function present(maker: PagePerson, workspace: WorkspaceId): Promise<boolean> {
	return server.host.root(
		async (ctx) => {
			const held = await ctx.get(Workspace, { workspace });
			try {
				const info = await until(held.info, (value) => value !== undefined, ctx);
				return info.present;
			} finally {
				held.release();
			}
		},
		context,
		{ principal: maker },
	);
}

function hangingServer(): Promise<{ port: number; sockets: Socket[]; close(): Promise<void> }> {
	const sockets: Socket[] = [];
	const listening: Server = createServer((socket) => {
		sockets.push(socket);
		socket.on("error", () => undefined);
		socket.on("data", () => undefined);
	});
	return new Promise((resolve) => {
		listening.listen(0, "127.0.0.1", () => {
			const address = listening.address();
			const port = typeof address === "object" && address !== null ? address.port : 0;
			resolve({
				port,
				sockets,
				close: () =>
					new Promise((done) => {
						for (const socket of sockets) socket.destroy();
						listening.close(() => done());
					}),
			});
		});
	});
}

function grant(
	maker: PagePerson,
	workspace: WorkspaceId,
	personId: PagePerson["person"],
	role: "editor" | "none" | "viewer",
) {
	return server.host.root(
		async (ctx) => {
			const held = await ctx.get(Workspace, { workspace });
			try {
				const setRole = held.setRole;
				if (setRole === undefined) throw new Error("setRole is not granted");
				await setRole({ party: { kind: "person", person: personId }, role }, ctx);
			} finally {
				held.release();
			}
		},
		context,
		{ principal: maker },
	);
}

function denyDefaults(maker: PagePerson, workspace: WorkspaceId, personId: PagePerson["person"]) {
	return server.host.root(
		async (ctx) => {
			const list = await ctx.get(ThingsList, { workspace, kind: SessionDefaultsKind.name, from: "here" });
			const watched = await list.list.watch(ctx);
			try {
				const row = watched.value.rows.find((item) => item.fixed && !item.hidden);
				if (row === undefined) throw new Error("the project has no defaults row");
				const held = await ctx.get(Workspace, { workspace });
				try {
					const setRole = held.setRole;
					if (setRole === undefined) throw new Error("setRole is not granted");
					await setRole({ party: { kind: "person", person: personId }, role: "none", thing: row.thing }, ctx);
				} finally {
					held.release();
				}
			} finally {
				await watched.stop();
				list.release();
			}
		},
		context,
		{ principal: maker },
	);
}

async function startIdes(specs: readonly { name: string; file: string; folders: readonly string[] }[]): Promise<{
	match: IdeWebSocketServer;
	extra?: IdeWebSocketServer;
	port: number;
}> {
	lockDir ??= await mkdtemp(join(tmpdir(), "pi-x-ide-preconnect-"));
	process.env.PI_X_IDE_LOCK_DIR = lockDir;
	let match: IdeWebSocketServer | undefined;
	let extra: IdeWebSocketServer | undefined;
	let port = 0;
	for (const spec of specs) {
		const ide = new IdeWebSocketServer(
			token,
			{ name: spec.name, ide: spec.name === "Foreign" ? "zed" : "vscode" },
			() => snapshot(spec.folders[0] ?? ""),
		);
		const started = await ide.start();
		ides.push(ide);
		await writeFile(
			join(lockDir, spec.file),
			JSON.stringify({
				version: 1,
				ide: spec.name === "Foreign" ? "zed" : "vscode",
				name: spec.name,
				transport: "ws",
				host: "127.0.0.1",
				port: started,
				authToken: token,
				workspaceFolders: spec.folders,
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			}),
		);
		match ??= ide;
		if (ide !== match) extra = ide;
		port = started;
	}
	if (match === undefined) throw new Error("no IDE");
	return { match, extra, port };
}

function snapshot(folder: string) {
	return {
		source: "vscode" as const,
		filePath: join(folder, "src", "app.ts"),
		workspaceFolder: folder,
		ranges: [
			{
				text: selectionText,
				selection: { start: { line: 9, character: 0 }, end: { line: 9, character: 16 } },
			},
		],
	};
}

type Control = {
	list(
		input: Record<string, never>,
		ctx: object,
	): Promise<{ id: string; name: string; workspaces: string[]; pid: number | null; connected: boolean }[]>;
	connect(input: { ide: string }, ctx: object): Promise<null>;
	unbind(input: Record<string, never>, ctx: object): Promise<null>;
	release(): void;
	preview: Parameters<typeof until>[0];
	status: Parameters<typeof until>[0];
	folder: Parameters<typeof until>[0];
};

type Held = {
	list(): Promise<{ id: string; name: string; workspaces: string[]; pid: number | null; connected: boolean }[]>;
	connect(ide: string): Promise<unknown>;
	unbind(): Promise<unknown>;
	seen(path: string): Promise<unknown>;
	previewNow(wanted?: null): Promise<unknown>;
	statusNow(wanted?: string): Promise<unknown>;
	folderWatch(): Parameters<typeof until>[0];
};

function hold(
	maker: PagePerson,
	workspace: WorkspaceId,
	mount: string,
	run: (held: Held) => Promise<void>,
): Promise<void>;
function hold<T>(maker: PagePerson, workspace: WorkspaceId, mount: string, run: (held: Held) => Promise<T>): Promise<T>;
function hold<T>(
	maker: PagePerson,
	workspace: WorkspaceId,
	mount: string,
	run: (held: Held) => Promise<T>,
): Promise<T> {
	return server.host.root(
		async (ctx) => {
			const held = (await ctx.get(ProjectIdeControl, { workspace, mount })) as Control;
			try {
				return await run({
					list: () => held.list({}, ctx),
					connect: (ide) => held.connect({ ide }, ctx),
					unbind: () => held.unbind({}, ctx),
					seen: (path) =>
						until(
							held.preview,
							(value) => (value as { path?: string } | null)?.path === path,
							within("project preview", context),
						),
					previewNow: (wanted?: null) =>
						until(
							held.preview,
							(value) => (wanted === undefined ? value !== undefined : value === wanted),
							within("preview", context),
						),
					statusNow: (wanted?: string) =>
						until(
							held.status,
							(value) => (wanted === undefined ? value !== undefined : value === wanted),
							within("project status", context),
						),
					folderWatch: () => held.folder,
				});
			} finally {
				held.release();
			}
		},
		context,
		{ principal: maker },
	);
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A socket close is reported on the next event-loop turn. */
async function untilClosed(ide: IdeWebSocketServer): Promise<void> {
	for (let attempt = 0; attempt < 50 && ide.clientCount !== 0; attempt += 1) await delay(10);
	assert.equal(ide.clientCount, 0);
}
