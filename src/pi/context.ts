// ABOUTME: Tracks editor selection state and injects selected IDE context into user prompts.
// ABOUTME: Wraps Pi prompt lifecycle hooks so context formatting failures stay inside the extension.
import { isDeepStrictEqual } from "node:util";
import type {
  ContextWithSystemEvent,
  ExtensionAPI,
  ExtensionContext,
  SessionEntry,
} from "@earendil-works/pi-coding-agent" with {
  "resolution-mode": "import",
};
import {
  formatRangeMention,
  formatEditorContext,
  SYSTEM_REMINDER_TAG,
  SELECTED_CONTEXT_MARKER,
} from "../shared/format.js";
import { readPiConfigContextPlacement } from "../shared/config.js";
import { DEFAULT_CONTEXT_PLACEMENT, type ContextPlacement } from "../shared/config-options.js";
import { DIAGNOSTIC_CONTEXT_MARKER } from "./diagnostics.js";
import { runPiBoundary } from "./safety.js";
import type { PiIdeRuntime, SelectionAttachment } from "./state.js";
import { updateIdeUi } from "./ui.js";

export { clearLatestSelection, setLatestSelection } from "./selection.js";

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

function clearHistoricalSelection(runtime: PiIdeRuntime): void {
  runtime.historicalSelection = undefined;
  runtime.attachState = runtime.latestSelection ? "sent" : "idle";
}

// At message_end Pi has not assigned an ID yet. By request time the initiating
// user entry is durable, even if more messages followed it.
function saveAttachment(pi: ExtensionAPI, runtime: PiIdeRuntime, ctx: ExtensionContext): void {
  const turn = runtime.turnSelection;
  if (!turn) return;
  runtime.turnSelection = undefined;
  const branch = ctx.sessionManager.getBranch();
  const previous = turn.afterId === null ? -1 : branch.findIndex((entry) => entry.id === turn.afterId);
  if (turn.afterId !== null && previous < 0) return;
  for (const entry of branch.slice(previous + 1)) {
    if (entry.type !== "message" || entry.message.role !== "user") continue;
    if (messageContainsMarker(entry.message)) return;
    pi.appendEntry(ATTACHMENT_TYPE, { ...turn.attachment, targetId: entry.id });
    if (runtime.historicalSelection === turn.attachment) clearHistoricalSelection(runtime);
    else if (turn.liveKey && runtime.latestSelectionKey === turn.liveKey) runtime.attachState = "sent";
    updateIdeUi(runtime, ctx);
    return;
  }
}

function projectAttachments(event: ContextWithSystemEvent, ctx: ExtensionContext) {
  const { entries } = ctx.sessionManager.buildSessionProjection();
  const attachments = new Map<string, SelectionAttachment>();
  for (const { sourceEntry } of entries) {
    const data = readAttachment(sourceEntry);
    if (data) attachments.set(data.targetId, data);
  }
  if (!attachments.size) return;

  // The request contains clones without IDs. Skip ambiguous timestamps and
  // messages removed or rewritten by another extension.
  const messages = event.messages.slice();
  const users = new Map<number, number>();
  messages.forEach((message, index) => {
    if (message.role !== "user") return;
    users.set(message.timestamp, users.has(message.timestamp) ? -1 : index);
  });
  for (const {
    sourceEntry,
    messages: [original],
  } of entries) {
    const attachment = attachments.get(sourceEntry.id);
    if (!attachment || original?.role !== "user") continue;
    const index = users.get(original.timestamp);
    if (index === undefined || index < 0) continue;
    const message = messages[index];
    if (
      message.role !== "user" ||
      !isDeepStrictEqual(message.content, original.content) ||
      messageContainsMarker(message)
    )
      continue;
    messages[index] = mergeIntoUserMessage(message, attachment.block, attachment.placement);
  }
  return { messages };
}

export function registerContextHandlers(pi: ExtensionAPI, runtime: PiIdeRuntime): void {
  let restoring: StoredAttachment | undefined;
  pi.on("session_before_tree", (event, ctx) =>
    runPiBoundary(
      "Pi session_before_tree",
      runtime,
      () => {
        restoring = undefined;
        if (!runtime.enabled) return;
        const target = ctx.sessionManager.getEntry(event.preparation.targetId);
        if (target?.type !== "message" || target.message.role !== "user") return;
        for (const entry of ctx.sessionManager.getEntries()) {
          const data = readAttachment(entry);
          if (data?.targetId === target.id) {
            restoring = data;
            break;
          }
        }
      },
      ctx,
    ),
  );
  pi.on("session_tree", (_event, ctx) =>
    runPiBoundary(
      "Pi session_tree",
      runtime,
      () => {
        const history = restoring;
        restoring = undefined;
        if (runtime.historicalSelection) clearHistoricalSelection(runtime);
        // Pi does not replace a non-empty draft when navigating.
        if (runtime.enabled && history && !ctx.ui.getEditorText().trim()) {
          runtime.historicalSelection = history;
          runtime.attachState = "pending";
        }
        updateIdeUi(runtime, ctx);
      },
      ctx,
    ),
  );

  pi.on("before_agent_start", (event, ctx) =>
    runPiBoundary(
      "Pi before_agent_start",
      runtime,
      () => {
        runtime.ctx = ctx;
        runtime.turnSelection = undefined;
        if (!runtime.enabled || event.messageType !== "user" || runtime.attachState !== "pending") return;
        if (runtime.historicalSelection) {
          runtime.turnSelection = { afterId: ctx.sessionManager.getLeafId(), attachment: runtime.historicalSelection };
          return;
        }
        const live = runtime.latestSelection;
        if (!live) return;
        const attachment = {
          block: formatEditorContext(live) + "\n",
          label: formatRangeMention(live, { cwd: ctx.cwd }),
          placement: readPiConfigContextPlacement({ projectDir: ctx.cwd }),
        };
        runtime.turnSelection = {
          afterId: ctx.sessionManager.getLeafId(),
          attachment,
          liveKey: runtime.latestSelectionKey,
        };
      },
      ctx,
    ),
  );

  // Returning a changed list from "context" folds later system and tool
  // patches into the initial prompt, invalidating the cached prefix.
  pi.on("context_with_system", (event, ctx) =>
    runPiBoundary(
      "Pi context_with_system",
      runtime,
      () => {
        runtime.ctx = ctx;
        if (!runtime.enabled) return;
        saveAttachment(pi, runtime, ctx);
        return projectAttachments(event, ctx);
      },
      ctx,
    ),
  );
}

type UserContentBlock =
  | { type: "text"; text: string; textSignature?: string }
  | { type: "image"; data: string; mimeType: string };

type MergeableUserMessage = {
  role: "user";
  content: string | UserContentBlock[];
};

// Exported for tests: placement ordering is the contract the contextPlacement option controls.
export function mergeIntoUserMessage<T extends MergeableUserMessage>(
  message: T,
  text: string,
  placement: ContextPlacement = DEFAULT_CONTEXT_PLACEMENT,
): T {
  const block: UserContentBlock = { type: "text", text };
  const content = normalizeUserContent(message.content);
  return {
    ...message,
    content: placement === "append" ? [...content, block] : [block, ...content],
  };
}

function normalizeUserContent(content: MergeableUserMessage["content"]): UserContentBlock[] {
  return typeof content === "string" ? [{ type: "text", text: content }] : content;
}

function messageContainsMarker(message: MergeableUserMessage): boolean {
  const serialized = JSON.stringify(message);
  return (
    serialized.includes(`<${SYSTEM_REMINDER_TAG}><${SELECTED_CONTEXT_MARKER}>`) ||
    serialized.includes(DIAGNOSTIC_CONTEXT_MARKER)
  );
}
