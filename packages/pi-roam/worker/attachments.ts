// A conversation's persisted selection attachments. Durable keeps the document in the session's own store.

import type { Context } from "@earendil-works/pi-roam/v1";
import { type ConversationId, defineDoc, type EntryId, type Harness } from "@earendil-works/pi-roam/v1/worker";
import { piXIdePlugin } from "../plugin.ts";

/** One human input whose first model request froze a selection. `block: null` froze a dropped one. */
export type StoredAttachment = {
	/** The input entry the block belongs to. */
	entry: EntryId;
	/** The formatted block included on that entry's model requests; `null` when none is replayed. */
	block: string | null;
};

/** Reads and records one conversation's attachments in its Durable document. */
export type AttachmentStore = {
	list(conversationId: ConversationId, context: Context): Promise<readonly StoredAttachment[]>;
	/** Records `attachment` for its entry, replacing an earlier block (a dropped freeze becomes `null`). */
	put(conversationId: ConversationId, attachment: StoredAttachment, context: Context): Promise<void>;
};

/** The plugin's conversation document: each input's frozen selection block, persisted with the session. */
export const AttachmentDoc = defineDoc<{ items: StoredAttachment[] }>({
	kind: piXIdePlugin.id("attachments"),
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ items: [] }),
	checkpointWhen: () => true,
});

/** Stores attachments in `durable()`'s Harness; without one, keeps nothing. */
export function durableAttachments(durable: () => Harness | undefined): AttachmentStore {
	return {
		list: async (conversationId, context) => {
			const current = durable();
			if (current === undefined) return [];
			return (await current.snapshot(AttachmentDoc, conversationId, context))?.items ?? [];
		},
		put: async (conversationId, attachment, context) => {
			const current = durable();
			if (current === undefined) return;
			await current.commit(async (tx) => {
				const doc = await tx.doc(AttachmentDoc, conversationId);
				const existing = doc.items.find((item) => item.entry === attachment.entry);
				if (existing !== undefined) existing.block = attachment.block;
				else doc.items.push({ entry: attachment.entry, block: attachment.block });
			}, context);
		},
	};
}
