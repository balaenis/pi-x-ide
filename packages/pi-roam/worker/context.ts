// Adds one selection block to the model request of an accepted human message.
// The first request freezes the selection, or its absence, and keeps a block in the conversation's document.
// A retry, a tool round, or a later request replays the block without reading the selection again.

import { isDeepStrictEqual } from "node:util";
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
import type { AttachmentStore, StoredAttachment } from "./attachments.ts";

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
	/** The binding generation later attempts check; 0 for a block restored from the persisted document. */
	generation: number;
	block: string | null;
	dropped: boolean;
};

/**
 * One extra text block on a copy of the proven human message.
 * The draft, the stored entry, and every other message stay as they were.
 */
export function selectionContextExtension(
	source: SelectionSource,
	submissions: SubmissionLookup,
	attachments: AttachmentStore,
): Extension {
	const frozen = new Map<string, Freeze>();
	return {
		name: "pi-x-ide.selection",
		hooks: [
			hook(GenerationTask, {
				beforeRequest: async (request, api, ctx) => {
					const next = await projectRequest(request.messages, api, ctx, source, submissions, attachments, frozen);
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
	attachments: AttachmentStore,
	frozen: Map<string, Freeze>,
): Promise<Message[] | undefined> {
	const live = await api.snapshot(LiveDoc, api.conversationId, ctx);
	const inputs = live?.run?.inputs;
	if (inputs === undefined) return undefined;
	const messages = request.slice();
	const stored = await attachments.list(api.conversationId, ctx);
	const storedBlocks = new Map<EntryId, string | null>();
	for (const item of stored) storedBlocks.set(item.entry, item.block);
	const handled = new Set<EntryId>();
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
		const freeze = await freezeOf(api, status.entry, author.person, source, attachments, storedBlocks, frozen, ctx);
		handled.add(status.entry);
		if (freeze.dropped || freeze.block === null) continue;
		const next = messages[index];
		if (next === undefined) continue;
		messages[index] = withBlock(next, freeze.block);
		changed = true;
	}
	if (await replayStored(api, ctx, messages, stored, handled)) changed = true;
	return changed ? messages : undefined;
}

async function freezeOf(
	api: HookApi,
	entry: EntryId,
	person: PersonId,
	source: SelectionSource,
	attachments: AttachmentStore,
	stored: ReadonlyMap<EntryId, string | null>,
	frozen: Map<string, Freeze>,
	ctx: Context,
): Promise<Freeze> {
	const key = `${api.conversationId}:${entry}`;
	const existing = frozen.get(key);
	if (existing !== undefined) {
		if (!existing.dropped && existing.block !== null && existing.generation > 0) {
			const ok = await source.held(conversationKey(api.conversationId), person, existing.generation, ctx);
			if (!ok) {
				existing.dropped = true;
				await attachments.put(api.conversationId, { entry, block: null }, ctx);
			}
		}
		return existing;
	}
	if (stored.has(entry)) {
		const restored: Freeze = { generation: 0, block: stored.get(entry) ?? null, dropped: false };
		frozen.set(key, restored);
		return restored;
	}
	const captured = await source.capture(conversationKey(api.conversationId), person, ctx);
	const created: Freeze = { generation: captured.generation, block: captured.block, dropped: false };
	frozen.set(key, created);
	// The frozen result, including an empty one, survives a worker restart with the conversation's data.
	await attachments.put(api.conversationId, { entry, block: created.block }, ctx);
	return created;
}

/**
 * Replays every stored block onto its original message of this request, when the entry is still visible and the
 * message's content is unchanged. An edited message gets no block. An entry handled above is left as it was.
 */
async function replayStored(
	api: HookApi,
	ctx: Context,
	messages: Message[],
	stored: readonly StoredAttachment[],
	handled: ReadonlySet<EntryId>,
): Promise<boolean> {
	const users = new Map<number, number[]>();
	for (let index = 0; index < messages.length; index += 1) {
		const message = messages[index];
		if (message === undefined || message.role !== "user" || typeof message.timestamp !== "number") continue;
		const indexes = users.get(message.timestamp);
		if (indexes === undefined) users.set(message.timestamp, [index]);
		else indexes.push(index);
	}
	const applied = new Set<number>();
	let changed = false;
	for (const item of stored) {
		const block = item.block;
		if (block === null || handled.has(item.entry)) continue;
		const record = await api.entry(item.entry, ctx);
		const original = record?.model?.[0];
		if (original === undefined || original.role !== "user" || typeof original.timestamp !== "number") continue;
		const candidates = users.get(original.timestamp);
		if (candidates === undefined) continue;
		const matches = candidates.filter((index) => {
			if (applied.has(index)) return false;
			const message = messages[index];
			return message !== undefined && message.role === "user" && isDeepStrictEqual(message.content, original.content);
		});
		if (matches.length !== 1) continue;
		const index = matches[0];
		const message = index === undefined ? undefined : messages[index];
		if (index === undefined || message === undefined) continue;
		messages[index] = withBlock(message, block);
		applied.add(index);
		changed = true;
	}
	return changed;
}

function withBlock(message: Message, text: string): Message {
	const block = { type: "text" as const, text };
	if (message.role !== "user") return message;
	if (typeof message.content === "string") {
		return { ...message, content: [{ type: "text" as const, text: message.content }, block] };
	}
	return { ...message, content: [...message.content, block] };
}
