// The selection block is added to the model request, not to the transcript or the draft.
// The first request of an input freezes the selection. A later request of that input does not read it again.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, num, obj, type PersonId, type PluginName } from "@earendil-works/pi-roam/v1";
import { type InputAuthor, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
	createModels,
	createRegistry,
	defineExtension,
	defineTool,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	Harness,
	MemoryStorage,
} from "@earendil-works/pi-roam/v1/worker";
import type { CapturedSelection } from "../server/binding.ts";
import { formatCapturedSelection, selectionContextExtension } from "../worker/context.ts";

const author = {
	kind: "person" as const,
	person: ids.person("alex"),
	name: "Alex",
};
const selection: CapturedSelection = {
	path: "src/app.ts",
	text: "const value = 1;",
	startLine: 9,
	endLine: 20,
};
const later: CapturedSelection = {
	path: "src/next.ts",
	text: "const next = 2;",
	startLine: 3,
	endLine: 4,
};

type SeenMessage = { readonly role?: string; readonly content?: unknown };

function texts(message: SeenMessage | undefined): string[] {
	const content = message?.content;
	if (typeof content === "string") return [content];
	if (!Array.isArray(content)) return [];
	return content.flatMap((part) =>
		part !== null && typeof part === "object" && "text" in part && typeof part.text === "string" ? [part.text] : [],
	);
}

function marked(messages: readonly SeenMessage[], block: string): number[] {
	return messages.flatMap((message, index) => (texts(message).includes(block) ? [index] : []));
}

async function capture(options: {
	readonly selections: readonly (CapturedSelection | null)[];
	/** When set, only this person receives the selection. Another author still asks, and gets none. */
	readonly bound?: PersonId;
	readonly held?: (call: number) => boolean;
	readonly inputs: readonly { readonly text: string; readonly author?: InputAuthor }[];
	readonly responses: readonly ReturnType<typeof fauxAssistantMessage>[];
	readonly withTool?: boolean;
}): Promise<{ readonly seen: readonly (readonly SeenMessage[])[]; readonly captures: number }> {
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const seen: SeenMessage[][] = [];
	faux.setResponses([
		...options.responses.map((response) => (transcript: { messages: SeenMessage[] }) => {
			seen.push(transcript.messages);
			return response;
		}),
	]);
	const registry = createRegistry();
	let captures = 0;
	let holds = 0;
	let durable: Harness | undefined;
	const extension = selectionContextExtension(
		{
			capture: async (_conversation, person) => {
				const expected = options.inputs[captures]?.author ?? author;
				if (expected.kind === "person") assert.equal(person, expected.person);
				const allowed = options.bound === undefined || person === options.bound;
				const selection = !allowed
					? null
					: captures < options.selections.length
						? (options.selections[captures] ?? null)
						: later;
				captures += 1;
				return { generation: captures, selection };
			},
			held: async () => {
				holds += 1;
				return options.held?.(holds) ?? true;
			},
		},
		{
			submission: (id, ctx) => durable?.submission(id, ctx) ?? Promise.resolve(undefined),
		},
	);
	const count = defineTool({
		name: "count",
		description: "Count",
		parameters: obj({ n: num() }),
		execute: async () => ({ output: [{ type: "text" as const, text: "1" }] }),
	});
	const tools = defineExtension({ name: "count", tools: [count] });
	registry.install(extension);
	if (options.withTool === true) registry.install(tools);
	const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
	durable = harness;
	try {
		const model = faux.getModel();
		const root = await harness.root(context, {
			agent: {
				model: { provider: model.provider, modelId: model.id },
				extensions: options.withTool === true ? [extension, tools] : [extension],
			},
		});
		for (const input of options.inputs) {
			const draft = inputDraft(input.author ?? author, input.text, []);
			const submission = await root.submit(draft, context);
			const settled = await submission.wait(context);
			assert.equal(settled.status, "done", JSON.stringify(settled));
			assert.equal(draft.content.length, 2);
			if (settled.status !== "done") continue;
			const page = await root.entries({}, 50, undefined, context);
			const stored = page.items.find((entry) => entry.id === settled.entry);
			assert.equal(
				texts(stored?.model?.[0]).some((part) => part.includes("selected-context")),
				false,
			);
		}
		return { seen, captures };
	} finally {
		await harness.close(context);
	}
}

it("formats the captured selection as one IDE context block", () => {
	const block = formatCapturedSelection(selection);
	assert.match(block, /<system-reminder><selected-context>/);
	assert.match(block, /L9-L20/);
	assert.match(block, /`src\/app\.ts`/);
	assert.match(block, /const value = 1;/);
	assert.match(block, /This may or may not be relevant\./);
	assert.equal(block.includes("selected-context"), true);
});

it("adds one block to the proven human message and leaves the draft unchanged", async () => {
	const block = formatCapturedSelection(selection);
	const { seen, captures } = await capture({
		selections: [selection],
		inputs: [{ text: "hello" }],
		responses: [fauxAssistantMessage("ok")],
	});
	const messages = seen[0];
	assert.ok(messages !== undefined);
	const hits = marked(messages, block);
	assert.deepEqual(hits, [messages.findLastIndex((message) => message.role === "user")]);
	const parts = texts(messages[hits[0] ?? -1]);
	assert.equal(parts.filter((part) => part === block).length, 1);
	assert.equal(parts.includes("hello"), true);
	assert.equal(parts[0]?.includes("Alex"), true);
	assert.equal(captures, 1);
});

it("freezes an empty selection and does not add a later one", async () => {
	const block = formatCapturedSelection(selection);
	const { seen, captures } = await capture({
		selections: [null],
		inputs: [{ text: "hello" }],
		responses: [
			fauxAssistantMessage("overloaded", { stopReason: "error", errorMessage: "overloaded" }),
			fauxAssistantMessage("ok"),
		],
	});
	assert.equal(seen.length, 2);
	for (const messages of seen) assert.deepEqual(marked(messages, block), []);
	assert.deepEqual(marked(seen[1] ?? [], formatCapturedSelection(later)), []);
	assert.equal(captures, 1);
});

it("keeps the frozen block on the tool round and does not read a newer selection", async () => {
	const block = formatCapturedSelection(selection);
	const { seen, captures } = await capture({
		selections: [selection],
		inputs: [{ text: "hello" }],
		responses: [
			fauxAssistantMessage(fauxToolCall("count", { n: 1 }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		],
		withTool: true,
	});
	assert.equal(seen.length, 2);
	for (const messages of seen) {
		const hits = marked(messages, block);
		assert.equal(hits.length, 1);
		assert.equal(messages[hits[0] ?? -1]?.role, "user");
		assert.equal(marked(messages, formatCapturedSelection(later)).length, 0);
	}
	assert.equal(captures, 1);
});

it("drops the frozen block when the binding is no longer authorized", async () => {
	const block = formatCapturedSelection(selection);
	const { seen, captures } = await capture({
		selections: [selection],
		held: () => false,
		inputs: [{ text: "hello" }],
		responses: [
			fauxAssistantMessage(fauxToolCall("count", { n: 1 }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		],
		withTool: true,
	});
	assert.equal(marked(seen[0] ?? [], block).length, 1);
	assert.deepEqual(marked(seen[1] ?? [], block), []);
	assert.equal(captures, 1);
});

it("keeps an earlier identical prompt free of the later selection", async () => {
	const block = formatCapturedSelection(selection);
	const { seen } = await capture({
		selections: [null, selection],
		inputs: [{ text: "same words" }, { text: "same words" }],
		responses: [fauxAssistantMessage("one"), fauxAssistantMessage("two")],
	});
	assert.equal(seen.length, 2);
	assert.deepEqual(marked(seen[0] ?? [], block), []);
	const second = seen[1] ?? [];
	const users = second.flatMap((message, index) => (message.role === "user" ? [index] : []));
	assert.equal(users.length, 2);
	const hits = marked(second, block);
	assert.deepEqual(hits, [users[1]]);
});

it("does not add a block to a plugin input", async () => {
	const block = formatCapturedSelection(selection);
	const { seen, captures } = await capture({
		selections: [selection],
		inputs: [
			{
				text: "hello",
				author: { kind: "plugin", plugin: "pi-x-ide" as PluginName, name: "Pi x IDE" },
			},
		],
		responses: [fauxAssistantMessage("ok")],
	});
	assert.ok(seen[0] !== undefined);
	assert.deepEqual(marked(seen[0], block), []);
	assert.equal(captures, 0);
});

it("does not attach the bound selection to another person's message", async () => {
	const block = formatCapturedSelection(selection);
	const ben = {
		kind: "person" as const,
		person: ids.person("ben"),
		name: "Ben",
	};
	const { seen, captures } = await capture({
		selections: [selection, selection],
		bound: author.person,
		inputs: [{ text: "from ben", author: ben }, { text: "from alex" }],
		responses: [fauxAssistantMessage("no"), fauxAssistantMessage("yes")],
	});
	assert.equal(captures, 2);
	assert.ok(seen[0] !== undefined);
	assert.deepEqual(marked(seen[0], block), []);
	assert.ok(seen[1] !== undefined);
	assert.equal(marked(seen[1], block).length, 1);
});

it("repeats one block when the model request is retried", async () => {
	const block = formatCapturedSelection(selection);
	const { seen, captures } = await capture({
		selections: [selection],
		inputs: [{ text: "hello" }],
		responses: [
			fauxAssistantMessage("overloaded", { stopReason: "error", errorMessage: "overloaded" }),
			fauxAssistantMessage("ok"),
		],
	});
	assert.equal(seen.length, 2);
	for (const messages of seen) {
		const hits = marked(messages, block);
		assert.equal(hits.length, 1);
		assert.equal(texts(messages[hits[0] ?? -1]).filter((part) => part === block).length, 1);
		assert.equal(marked(messages, formatCapturedSelection(later)).length, 0);
	}
	assert.equal(captures, 1);
});
