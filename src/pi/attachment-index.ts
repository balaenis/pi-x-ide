// ABOUTME: Tracks IDE attachments on the active Pi branch between model requests.
// ABOUTME: Pi resolves edits and compaction; only ordinary appends are indexed incrementally.
import type {
  ContextWithSystemEvent,
  ExtensionAPI,
  ExtensionContext,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { SelectionAttachment } from "./state.js";

type Manager = ExtensionContext["sessionManager"];
type UserMessage = Extract<ContextWithSystemEvent["messages"][number], { role: "user" }>;
type Match = { original: UserMessage; attachment: SelectionAttachment };
export type AttachmentMatches = Map<number, Match | undefined>;

const ATTACHMENT_TYPE = "pi-x-ide/selection";

type StoredAttachment = SelectionAttachment & { targetId: string };

function readAttachment(entry: SessionEntry): StoredAttachment | undefined {
  if (entry.type !== "custom" || entry.customType !== ATTACHMENT_TYPE) return;
  const data = entry.data as Partial<StoredAttachment> | undefined;
  if (
    typeof data?.targetId !== "string" ||
    typeof data.label !== "string" ||
    typeof data.block !== "string" ||
    (data.placement !== "prepend" && data.placement !== "append")
  )
    return;
  return { targetId: data.targetId, label: data.label, block: data.block, placement: data.placement };
}

// Undefined means the previous leaf is not on this branch.
export function entriesSince(manager: Manager, previous: string | null): SessionEntry[] | undefined {
  const entries: SessionEntry[] = [];
  let id = manager.getLeafId();
  while (id !== previous) {
    if (id === null) return;
    const entry = manager.getEntry(id);
    if (!entry) return;
    entries.push(entry);
    id = entry.parentId;
  }
  return entries.reverse();
}

export class AttachmentIndex {
  private sessionId?: string;
  // /tree can select a message outside the active branch. Build this separate
  // lookup only on first navigation, then track our own appends.
  private history?: Map<string, SelectionAttachment>;
  private leaf?: string | null;
  private readonly matches: AttachmentMatches = new Map();

  invalidate(): void {
    this.leaf = undefined;
    this.matches.clear();
  }

  private checkSession(manager: Manager): void {
    const sessionId = manager.getSessionId();
    if (this.sessionId === sessionId) return;
    this.invalidate();
    this.history = undefined;
    this.sessionId = sessionId;
  }

  historical(manager: Manager, targetId: string): SelectionAttachment | undefined {
    this.checkSession(manager);
    if (!this.history) {
      const history = new Map<string, SelectionAttachment>();
      for (const entry of manager.getEntries()) {
        const data = readAttachment(entry);
        if (data && !history.has(data.targetId)) history.set(data.targetId, data);
      }
      this.history = history;
    }
    return this.history.get(targetId);
  }

  append(pi: ExtensionAPI, manager: Manager, targetId: string, attachment: SelectionAttachment): void {
    this.checkSession(manager);
    pi.appendEntry(ATTACHMENT_TYPE, { ...attachment, targetId });
    this.history?.set(targetId, attachment);
  }

  current(manager: Manager): AttachmentMatches {
    this.checkSession(manager);
    const leaf = manager.getLeafId();
    if (this.leaf === leaf) return this.matches;
    const delta = this.leaf === undefined ? undefined : entriesSince(manager, this.leaf);
    if (!delta || !this.extend(delta)) this.rebuild(manager);
    this.leaf = leaf;
    return this.matches;
  }

  private add(original: UserMessage, attachment: SelectionAttachment): void {
    // The request has timestamps but no entry IDs. Never guess between collisions.
    const key = original.timestamp;
    this.matches.set(key, this.matches.has(key) ? undefined : { original, attachment });
  }

  private extend(delta: SessionEntry[]): boolean {
    const users = new Map<string, UserMessage>();
    for (const entry of delta) {
      if (entry.type === "compaction" || entry.type === "context_edit") return false;
      if (entry.type === "message" && entry.message.role === "user") users.set(entry.id, entry.message);
      const data = readAttachment(entry);
      if (!data) continue;
      const original = users.get(data.targetId);
      if (!original) return false;
      this.add(original, data);
    }
    return true;
  }

  private rebuild(manager: Manager): void {
    this.invalidate();
    const { entries } = manager.buildSessionProjection();
    const attachments = new Map<string, SelectionAttachment>();
    for (const { sourceEntry } of entries) {
      const data = readAttachment(sourceEntry);
      if (data) attachments.set(data.targetId, data);
    }
    if (!attachments.size) return;
    for (const {
      sourceEntry,
      messages: [original],
    } of entries) {
      const attachment = attachments.get(sourceEntry.id);
      if (attachment && original?.role === "user") this.add(original, attachment);
    }
  }
}
