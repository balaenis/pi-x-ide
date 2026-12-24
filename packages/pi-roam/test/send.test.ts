// A real session worker freezes the authorized selection on the first model request.
// The draft and the stored entry stay unchanged. A later IDE change does not replace the freeze.

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type SessionId,
	until,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, OneThing, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { type ConversationId, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { IdeControl, ProjectIdeControl } from "../contract.ts";
import { IdeWebSocketServer } from "../generated/ide-server.mjs";
import { AttachmentDoc } from "../worker/attachments.ts";
import { makeProject, projectFolder } from "./project.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const token = "send-test-token";

void it("puts the selection from the first request on that request only", async () => {
	const server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	let harness: TestHarness | undefined;
	let started: StartedIde | undefined;
	try {
		const maker = await owner(server, context);
		const machine = await thisDevice(maker, server);
		harness = await testHarness(
			server,
			{ plugins: [ROOT], location: { machine, folder: server.home } as Location },
			context,
		);
		const running = harness;
		await makePrivate(maker, server, running.session);
		const { main, folder } = await readMain(maker, server, running.session);
		started = await startIde(folder, "const bound = 1;");
		const ide = started.ide;
		const seen: string[][][] = [];
		const again: string[][][] = [];
		await server.host.root(
			async (ctx) => {
				const held = await ctx.get(IdeControl, { session: running.session, conversation: main });
				try {
					await held.bind({}, ctx);
					await until(
						held.selection,
						(value) => (value as { text?: string } | null)?.text === "const bound = 1;",
						within("bound selection", context),
					);
					replaceSelection(ide, folder, "const changed = 2;");
					await until(
						held.selection,
						(value) => (value as { text?: string } | null)?.text === "const changed = 2;",
						within("changed selection", context),
					);
					running.respond([
						(transcript: { messages: SeenMessage[] }) => {
							seen.push(userParts(transcript.messages));
							ide.broadcast(cleared());
							return fauxAssistantMessage(fauxToolCall("codemode", { code: "return 1;" }), {
								stopReason: "toolUse",
							});
						},
						(transcript: { messages: SeenMessage[] }) => {
							seen.push(userParts(transcript.messages));
							return fauxAssistantMessage("done");
						},
					]);
					const settled = await running.ask("hello", context);
					assert.equal(settled.status, "done");
					assert.equal(
						seen[0]?.[0]?.some((text) => text.includes("const changed = 2;")),
						true,
					);
					assert.equal(
						seen[0]?.[0]?.some((text) => text.includes("const bound = 1;")),
						false,
					);
					assert.equal(
						seen[1]?.[0]?.some((text) => text.includes("const changed = 2;")),
						true,
					);
					const stored = await storedUserText(running, settled);
					assert.equal(stored.includes("selected-context"), false);
					assert.equal(stored.includes("hello"), true);
					await until(held.selection, (value) => value === null, within("cleared selection", context));
					running.respond([
						(transcript: { messages: SeenMessage[] }) => {
							again.push(userParts(transcript.messages));
							return fauxAssistantMessage("next");
						},
					]);
					await running.ask("hello again", context);
					const [firstUser, againUser] = again[0] ?? [];
					assert.equal(
						firstUser?.some((text) => text.includes("const changed = 2;")),
						true,
					);
					assert.equal(firstUser?.filter((text) => text.includes("selected-context")).length, 1);
					assert.equal(
						againUser?.some((text) => text.includes("selected-context")),
						false,
					);
				} finally {
					held.release();
				}
			},
			context,
			{ principal: maker },
		);
		assert.equal(seen.length, 2);
	} finally {
		await started?.stop();
		await harness?.close(context);
		await server.close(context);
	}
});

void it("attaches a selection once until it changes, and marks it sent in the control", async () => {
	const server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	let harness: TestHarness | undefined;
	let started: StartedIde | undefined;
	try {
		const maker = await owner(server, context);
		const machine = await thisDevice(maker, server);
		harness = await testHarness(
			server,
			{ plugins: [ROOT], location: { machine, folder: server.home } as Location },
			context,
		);
		const running = harness;
		await makePrivate(maker, server, running.session);
		const { main, folder } = await readMain(maker, server, running.session);
		started = await startIde(folder, "const once = 1;");
		const ide = started.ide;
		const seen: string[][][] = [];
		await server.host.root(
			async (ctx) => {
				const held = await ctx.get(IdeControl, { session: running.session, conversation: main });
				try {
					await held.bind({}, ctx);
					await until(
						held.selection,
						(value) => (value as { text?: string } | null)?.text === "const once = 1;",
						within("bound selection", context),
					);
					await until(held.attach, (value) => value === "pending", within("pending selection", context));
					running.respond([
						(transcript: { messages: SeenMessage[] }) => {
							seen.push(userParts(transcript.messages));
							return fauxAssistantMessage("one");
						},
					]);

					const first = await running.ask("first", context);
					assert.equal(first.status, "done");
					assert.equal(seen[0]?.length, 1);
					assert.equal(seen[0]?.[0]?.filter((text) => text.includes("selected-context")).length, 1);
					assert.equal(
						seen[0]?.[0]?.some((text) => text.includes("const once = 1;")),
						true,
					);
					await until(held.attach, (value) => value === "sent", within("sent selection", context));

					// The worker restarts and reads the block back from the conversation's Durable document.
					await running.restart(context);
					const open = await running.harness(context);
					const persisted = await open.durable.snapshot(AttachmentDoc, Number(main) as ConversationId, context);
					assert.equal(persisted?.items.length, 1);
					assert.equal(persisted?.items[0]?.block?.includes("const once = 1;"), true);
					running.respond([
						(transcript: { messages: SeenMessage[] }) => {
							seen.push(userParts(transcript.messages));
							return fauxAssistantMessage("two");
						},
						(transcript: { messages: SeenMessage[] }) => {
							seen.push(userParts(transcript.messages));
							return fauxAssistantMessage("three");
						},
					]);

					const second = await running.ask("second", context);
					assert.equal(second.status, "done");
					assert.equal(seen[1]?.length, 2);
					assert.equal(seen[1]?.[0]?.filter((text) => text.includes("selected-context")).length, 1);
					assert.equal(
						seen[1]?.[0]?.some((text) => text.includes("const once = 1;")),
						true,
					);
					assert.equal(
						seen[1]?.[1]?.some((text) => text.includes("selected-context")),
						false,
					);
					assert.equal(
						seen[1]?.[1]?.some((text) => text.includes("second")),
						true,
					);
					await until(held.attach, (value) => value === "sent", within("sent selection", context));

					replaceSelection(ide, folder, "const changed = 2;");
					await until(held.attach, (value) => value === "pending", within("changed selection", context));
					const third = await running.ask("third", context);
					assert.equal(third.status, "done");
					assert.equal(seen[2]?.length, 3);
					assert.equal(seen[2]?.[0]?.filter((text) => text.includes("selected-context")).length, 1);
					assert.equal(
						seen[2]?.[0]?.some((text) => text.includes("const once = 1;")),
						true,
					);
					assert.equal(
						seen[2]?.[1]?.some((text) => text.includes("selected-context")),
						false,
					);
					assert.equal(seen[2]?.[2]?.filter((text) => text.includes("selected-context")).length, 1);
					assert.equal(
						seen[2]?.[2]?.some((text) => text.includes("const changed = 2;")),
						true,
					);
					assert.equal(
						seen[2]?.[2]?.some((text) => text.includes("const once = 1;")),
						false,
					);
					await until(held.attach, (value) => value === "sent", within("sent changed selection", context));
				} finally {
					held.release();
				}
			},
			context,
			{ principal: maker },
		);
		assert.equal(seen.length, 3);
	} finally {
		await started?.stop();
		await harness?.close(context);
		await server.close(context);
	}
});

void it("uses the released project IDE for a new shared session in that folder without binding", async () => {
	const server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	const harnesses: TestHarness[] = [];
	let started: StartedIde | undefined;
	const folders: string[] = [];
	try {
		const maker = await owner(server, context);
		const machine = await thisDevice(maker, server);
		const folder = await tempFolder(folders);
		const project = await makeProject(maker, server, folder);
		const placed = await projectFolder(maker, server, project);
		started = await startIde(placed, "const shared = 1;");
		const ide = started.ide;
		await connectProject(maker, server, project);
		assert.equal(ide.clientCount, 1);

		const first = await testHarness(
			server,
			{ plugins: [ROOT], location: { machine, folder: placed } as Location },
			context,
		);
		harnesses.push(first);
		await server.host.root(
			async (ctx) => {
				const workspace = await ctx.get(Workspace, { workspace: first.session });
				try {
					const info = await until(workspace.info, (value) => value !== undefined, ctx);
					assert.ok(info.present && !info.private);
				} finally {
					workspace.release();
				}
			},
			context,
			{ principal: maker },
		);
		const seen: string[][] = [];
		first.respond([
			(transcript: { messages: SeenMessage[] }) => {
				seen.push(userTexts(transcript.messages));
				replaceSelection(ide, placed, "const next = 2;");
				return fauxAssistantMessage(fauxToolCall("codemode", { code: "return 1;" }), {
					stopReason: "toolUse",
				});
			},
			(transcript: { messages: SeenMessage[] }) => {
				seen.push(userTexts(transcript.messages));
				return fauxAssistantMessage("done");
			},
		]);
		const settled = await first.ask("hello", context);
		assert.equal(settled.status, "done");
		assert.equal(
			seen[0]?.some((text) => text.includes("const shared = 1;")),
			true,
		);
		assert.equal(
			seen[0]?.some((text) => text.includes("const next = 2;")),
			false,
		);
		assert.equal(
			seen[1]?.some((text) => text.includes("const shared = 1;")),
			true,
		);
		assert.equal(
			seen[1]?.some((text) => text.includes("const next = 2;")),
			false,
		);
		const stored = await storedUserText(first, settled);
		assert.equal(stored.includes("selected-context"), false);
		assert.equal(stored.includes("hello"), true);

		const second = await privateSession(maker, server, machine, placed);
		harnesses.push(second);
		const { main } = await readMain(maker, server, second.session);
		await server.host.root(
			async (ctx) => {
				const view = await ctx.get(IdeControl, { session: second.session, conversation: main });
				try {
					await until(view.status, (value) => value === "connected", within("inherited IDE", ctx));
					assert.equal((await view.list({}, ctx))[0]?.connected, true);
					assert.equal(ide.clientCount, 1);
				} finally {
					view.release();
				}
			},
			context,
			{ principal: maker },
		);
		const reused: string[][] = [];
		second.respond([
			(transcript: { messages: SeenMessage[] }) => {
				reused.push(userTexts(transcript.messages));
				return fauxAssistantMessage("ok");
			},
		]);
		await second.ask("hello there", context);
		assert.equal(
			reused[0]?.some((text) => text.includes("const next = 2;")),
			true,
		);
		assert.equal(
			reused[0]?.some((text) => text.includes("const shared = 1;")),
			false,
		);

		const elsewhere = await tempFolder(folders);
		const other = await privateSession(maker, server, machine, elsewhere);
		harnesses.push(other);
		const missed: string[][] = [];
		other.respond([
			(transcript: { messages: SeenMessage[] }) => {
				missed.push(userTexts(transcript.messages));
				return fauxAssistantMessage("ok");
			},
		]);
		await other.ask("hello", context);
		assert.equal(
			missed[0]?.some((text) => text.includes("selected-context")),
			false,
		);
		assert.equal(ide.clientCount, 1);
	} finally {
		await started?.stop();
		await Promise.all(harnesses.map((harness) => harness.close(context)));
		await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
		await server.close(context);
	}
});

void it("adds nothing when the session has no IDE binding", async () => {
	const server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	let harness: TestHarness | undefined;
	try {
		const maker = await owner(server, context);
		const machine = await thisDevice(maker, server);
		harness = await testHarness(
			server,
			{ plugins: [ROOT], location: { machine, folder: server.home } as Location },
			context,
		);
		const seen: string[][] = [];
		harness.respond([
			(transcript: { messages: SeenMessage[] }) => {
				seen.push(userTexts(transcript.messages));
				return fauxAssistantMessage("ok");
			},
		]);
		await harness.ask("hello", context);
		assert.equal(
			seen[0]?.some((text) => text.includes("selected-context")),
			false,
		);
	} finally {
		await harness?.close(context);
		await server.close(context);
	}
});

type SeenMessage = { readonly role?: string; readonly content?: unknown };

function texts(message: SeenMessage | undefined): string[] {
	const content = message?.content;
	if (typeof content === "string") return [content];
	if (!Array.isArray(content)) return [];
	const parts: readonly unknown[] = content;
	return parts.flatMap((part) =>
		part !== null && typeof part === "object" && "text" in part && typeof part.text === "string" ? [part.text] : [],
	);
}

function userTexts(messages: readonly SeenMessage[]): string[] {
	return messages.filter((message) => message.role === "user").flatMap((message) => texts(message));
}

function userParts(messages: readonly SeenMessage[]): string[][] {
	return messages.filter((message) => message.role === "user").map((message) => texts(message));
}

function cleared() {
	return {
		jsonrpc: "2.0" as const,
		method: "selection_cleared",
		params: { source: "vscode", reason: "no-active-editor" },
	};
}

async function thisDevice(maker: PagePerson, server: TestServer): Promise<string> {
	return server.host.root(
		async (ctx) => {
			const device = await ctx.get(OneThing, { kind: ThisDevice.name });
			try {
				return device.thing.value;
			} finally {
				device.release();
			}
		},
		context,
		{ principal: maker },
	);
}

/** The test harness defaults to shared. Exercise the private case explicitly. */
async function makePrivate(maker: PagePerson, server: TestServer, session: SessionId): Promise<void> {
	await server.host.root(
		async (ctx) => {
			const workspace = await ctx.get(Workspace, { workspace: session });
			try {
				const setPrivate = workspace.setPrivate;
				if (setPrivate === undefined) throw new Error("setPrivate is not granted");
				await setPrivate({ private: true }, ctx);
			} finally {
				workspace.release();
			}
		},
		context,
		{ principal: maker },
	);
}

async function readMain(
	maker: PagePerson,
	server: TestServer,
	session: SessionId,
): Promise<{ main: string; folder: string }> {
	return server.host.root(
		async (ctx) => {
			const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(maker) });
			try {
				const answer = await until(access.answer, (value) => value !== undefined && value !== null, context);
				if (answer === null || answer === undefined) throw new Error("no agent");
				const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
				try {
					const main = await until(agent.main, (value) => typeof value === "string" && value.length > 0, context);
					const location = await until(agent.location, (value) => value !== undefined && value !== null, context);
					if (typeof main !== "string" || main.length === 0) throw new Error("no main");
					if (location === null || location === undefined) throw new Error("no folder");
					return { main, folder: location.folder };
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

async function storedUserText(harness: TestHarness, settled: { status: string; entry?: unknown }): Promise<string> {
	if (settled.status !== "done") return "";
	const open = await harness.harness(context);
	const root = await open.durable.root(context);
	const page = await root.entries({}, 50, undefined, context);
	const entry = page.items.find((item) => item.id === settled.entry);
	return texts(entry?.model?.[0]).join("\n");
}

type StartedIde = { readonly ide: IdeWebSocketServer; stop(): Promise<void> };

async function startIde(folder: string, text: string): Promise<StartedIde> {
	const lockDir = await mkdtemp(join(tmpdir(), "pi-x-ide-send-"));
	const ide = new IdeWebSocketServer(token, { name: "Test IDE", ide: "vscode" }, () => ({
		source: "vscode",
		filePath: join(folder, "src", "app.ts"),
		workspaceFolder: folder,
		ranges: [
			{
				text,
				selection: { start: { line: 1, character: 0 }, end: { line: 1, character: text.length } },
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
	return {
		ide,
		stop: async () => {
			if (process.env.PI_X_IDE_LOCK_DIR === lockDir) delete process.env.PI_X_IDE_LOCK_DIR;
			await ide.stop();
			await rm(lockDir, { recursive: true, force: true });
		},
	};
}

function tempFolder(folders: string[]): Promise<string> {
	return mkdtemp(join(tmpdir(), "pi-x-ide-send-project-")).then((folder) => {
		folders.push(folder);
		return folder;
	});
}

/** Opens the project page and drops it. The only matching IDE connects with no row clicked. */
async function connectProject(maker: PagePerson, server: TestServer, project: WorkspaceId): Promise<void> {
	await server.host.root(
		async (ctx) => {
			const held = await ctx.get(ProjectIdeControl, { workspace: project, mount: "start" });
			try {
				await until(held.preview, (value) => value?.path === "src/app.ts", within("project preview", context));
			} finally {
				held.release();
			}
		},
		context,
		{ principal: maker },
	);
}

async function privateSession(
	maker: PagePerson,
	server: TestServer,
	machine: string,
	folder: string,
): Promise<TestHarness> {
	const harness = await testHarness(server, { plugins: [ROOT], location: { machine, folder } as Location }, context);
	await makePrivate(maker, server, harness.session);
	return harness;
}

function replaceSelection(ide: IdeWebSocketServer, folder: string, text: string) {
	ide.broadcast({
		jsonrpc: "2.0",
		method: "selection_changed",
		params: {
			source: "vscode",
			filePath: join(folder, "src", "app.ts"),
			workspaceFolder: folder,
			ranges: [
				{
					text,
					selection: { start: { line: 4, character: 0 }, end: { line: 4, character: text.length } },
				},
			],
		},
	});
}
