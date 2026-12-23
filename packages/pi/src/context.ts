// ABOUTME: Tracks editor selection state and injects selected IDE context into user prompts.
// ABOUTME: Wraps Pi prompt lifecycle hooks so context formatting failures stay inside the extension.
import { isDeepStrictEqual } from "node:util";
import type { ContextWithSystemEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent" with {
  "resolution-mode": "import",
};
import {
  formatRangeMention,
  formatEditorContext,
  SYSTEM_REMINDER_TAG,
  SELECTED_CONTEXT_MARKER,
} from "../../../src/shared/format.js";
import { readPiConfigContextPlacement } from "../../../src/shared/config.js";
import { DEFAULT_CONTEXT_PLACEMENT, type ContextPlacement } from "../../../src/shared/config-options.js";
import { AttachmentIndex, entriesSince, type AttachmentMatches } from "./attachment-index.js";
import { DIAGNOSTIC_CONTEXT_MARKER } from "./diagnostics.js";
import { runPiBoundary } from "./safety.js";
import type { PiIdeRuntime, SelectionAttachment } from "./state.js";
import { updateIdeUi } from "./ui.js";

export { clearLatestSelection, setLatestSelection } from "./selection.js";

function clearHistoricalSelection(runtime: PiIdeRuntime): void {
  runtime.historicalSelection = undefined;
  runtime.attachState = runtime.latestSelection ? "sent" : "idle";
}

// At message_end Pi has not assigned an ID yet. By request time the initiating
// user entry is durable, even if more messages followed it.
function saveAttachment(pi: ExtensionAPI, runtime: PiIdeRuntime, ctx: ExtensionContext, index: AttachmentIndex): void {
  const turn = runtime.turnSelection;
  if (!turn) return;
  runtime.turnSelection = undefined;
  for (const entry of entriesSince(ctx.sessionManager, turn.afterId) ?? []) {
    if (entry.type !== "message" || entry.message.role !== "user") continue;
    if (messageContainsMarker(entry.message)) return;
    index.append(pi, ctx.sessionManager, entry.id, turn.attachment);
    if (runtime.historicalSelection === turn.attachment) clearHistoricalSelection(runtime);
    else if (turn.liveKey && runtime.latestSelectionKey === turn.liveKey) runtime.attachState = "sent";
    updateIdeUi(runtime, ctx);
    return;
  }
}

function projectAttachments(event: ContextWithSystemEvent, matches: AttachmentMatches) {
  if (!matches.size) return;
  const indices = new Map<number, number>();
  event.messages.forEach((message, index) => {
    if (message.role !== "user" || !matches.has(message.timestamp)) return;
    const key = message.timestamp;
    indices.set(key, indices.has(key) ? -1 : index);
  });
  let messages: ContextWithSystemEvent["messages"] | undefined;
  for (const [key, index] of indices) {
    const match = matches.get(key);
    if (!match || index < 0) continue;
    const message = event.messages[index];
    if (
      message.role !== "user" ||
      !isDeepStrictEqual(message.content, match.original.content) ||
      messageContainsMarker(message)
    )
      continue;
    messages ??= event.messages.slice();
    messages[index] = mergeIntoUserMessage(message, match.attachment.block, match.attachment.placement);
  }
  return messages ? { messages } : undefined;
}

export function registerContextHandlers(pi: ExtensionAPI, runtime: PiIdeRuntime): void {
  let index = new AttachmentIndex();
  let restoring: SelectionAttachment | undefined;
  pi.on("session_start", () => {
    index = new AttachmentIndex();
    restoring = undefined;
    runtime.turnSelection = undefined;
    if (runtime.historicalSelection) clearHistoricalSelection(runtime);
  });
  pi.on("session_compact", () => index.invalidate());
  pi.on("session_before_tree", (event, ctx) =>
    runPiBoundary(
      "Pi session_before_tree",
      runtime,
      () => {
        restoring = undefined;
        if (!runtime.enabled) return;
        const target = ctx.sessionManager.getEntry(event.preparation.targetId);
        if (target?.type !== "message" || target.message.role !== "user") return;
        restoring = index.historical(ctx.sessionManager, target.id);
      },
      ctx,
    ),
  );
  pi.on("session_tree", (_event, ctx) =>
    runPiBoundary(
      "Pi session_tree",
      runtime,
      () => {
        index.invalidate();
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
        saveAttachment(pi, runtime, ctx, index);
        return projectAttachments(event, index.current(ctx.sessionManager));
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
