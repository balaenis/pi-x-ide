// Adds one selection block to the model request of an accepted human message.
// The first request freezes the selection, or its absence. A retry or a tool round does not read it again.

import type { Context, PersonId } from "@earendil-works/pi-roam/v1";
import { conversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	type EntryId,
	type Extension,
	GenerationTask,
	type HookApi,
	hook,
	LiveDoc,
	type Message,
	type Submission,
	type SubmissionId,
} from "@earendil-works/pi-roam/v1/worker";

export type FrozenSelection = {
	readonly generation: number;
	/** The selection block the server formatted (same text as the CLI attaches); null when there is none. */
	readonly block: string | null;
};

/** What the worker asks the server. `held` must not return selection text. The person is the message author. */
export type SelectionSource = {
	capture(conversation: string, person: PersonId, context: Context): Promise<FrozenSelection>;
	held(conversation: string, person: PersonId, generation: number, context: Context): Promise<boolean>;
};

/** The public submission handle (`Harness.submission`). */
export type SubmissionLookup = {
	submission(id: SubmissionId, context: Context): Promise<Submission | undefined>;
};

type Freeze = {
	generation: number;
	block: string | null;
	dropped: boolean;
};

/**
 * One extra text block on a copy of the proven human message.
 * The draft, the stored entry, and every other message stay as they were.
 */
export function selectionContextExtension(source: SelectionSource, submissions: SubmissionLookup): Extension {
	const frozen = new Map<string, Freeze>();
	return {
		name: "pi-x-ide.selection",
		hooks: [
			hook(GenerationTask, {
				beforeRequest: async (request, api, ctx) => {
					const next = await projectRequest(request.messages, api, ctx, source, submissions, frozen);
					return next === undefined ? undefined : { messages: next };
				},
				onRunEnd: (_end, api) => {
					const prefix = `${api.conversationId}:`;
					for (const key of frozen.keys()) {
						if (key.startsWith(prefix)) frozen.delete(key);
					}
				},
			}),
		],
	};
}

async function projectRequest(
	request: readonly Message[],
	api: HookApi,
	ctx: Context,
	source: SelectionSource,
	submissions: SubmissionLookup,
	frozen: Map<string, Freeze>,
): Promise<Message[] | undefined> {
	const live = await api.snapshot(LiveDoc, api.conversationId, ctx);
	const inputs = live?.run?.inputs;
	if (inputs === undefined) return undefined;
	const messages = request.slice();
	let changed = false;
	for (const input of inputs) {
		const submission = await submissions.submission(input, ctx);
		if (submission === undefined) continue;
		const status = await submission.status(ctx);
		if (status.status !== "placed" && status.status !== "done") continue;
		if (status.entry === undefined) continue;
		const record = await api.entry(status.entry, ctx);
		const author = record === undefined ? undefined : inputAuthor(record);
		if (author?.kind !== "person") continue;
		const target = record?.model?.[0];
		if (target === undefined) continue;
		const index = messages.indexOf(target);
		if (index < 0) continue;
		const freeze = await freezeOf(api, status.entry, author.person, source, frozen, ctx);
		if (freeze.dropped || freeze.block === null) continue;
		const next = messages[index];
		if (next === undefined) continue;
		messages[index] = withBlock(next, freeze.block);
		changed = true;
	}
	return changed ? messages : undefined;
}

async function freezeOf(
	api: HookApi,
	entry: EntryId,
	person: PersonId,
	source: SelectionSource,
	frozen: Map<string, Freeze>,
	ctx: Context,
): Promise<Freeze> {
	const key = `${api.conversationId}:${entry}`;
	const existing = frozen.get(key);
	if (existing !== undefined) {
		if (!existing.dropped && existing.block !== null) {
			const ok = await source.held(conversationKey(api.conversationId), person, existing.generation, ctx);
			if (!ok) existing.dropped = true;
		}
		return existing;
	}
	const captured = await source.capture(conversationKey(api.conversationId), person, ctx);
	const created: Freeze = { generation: captured.generation, block: captured.block, dropped: false };
	frozen.set(key, created);
	return created;
}

function withBlock(message: Message, text: string): Message {
	const block = { type: "text" as const, text };
	if (message.role !== "user") return message;
	if (typeof message.content === "string") {
		return { ...message, content: [{ type: "text" as const, text: message.content }, block] };
	}
	return { ...message, content: [...message.content, block] };
}
