// ABOUTME: Tracks editor selection state and injects selected IDE context into user prompts.
// ABOUTME: Injects per LLM request so stored user messages stay pristine for /tree navigation.
import type { ContextEvent, ExtensionAPI } from "@earendil-works/pi-coding-agent" with {
  "resolution-mode": "import",
};
import { formatEditorContext, SYSTEM_REMINDER_TAG, SELECTED_CONTEXT_MARKER } from "../shared/format.js";
import { readPiConfigContextPlacement } from "../shared/config.js";
import { DEFAULT_CONTEXT_PLACEMENT, type ContextPlacement } from "../shared/config-options.js";
import { DIAGNOSTIC_CONTEXT_MARKER } from "./diagnostics.js";
import { runPiBoundary } from "./safety.js";
import type { PiIdeRuntime } from "./state.js";
import { updateIdeUi } from "./ui.js";

export { clearLatestSelection, setLatestSelection } from "./selection.js";

export function registerContextHandlers(pi: ExtensionAPI, runtime: PiIdeRuntime): void {
  pi.on("before_agent_start", (_event, ctx) =>
    runPiBoundary(
      "Pi before_agent_start",
      runtime,
      () => {
        runtime.ctx = ctx;
        if (!runtime.enabled) return;
        if (!runtime.latestSelection) return;
        if (runtime.attachState !== "pending") return;

        runtime.turnSelection = runtime.latestSelection;
      },
      ctx,
    ),
  );

  // Merge the active editor context into the last user message of each LLM
  // request. The stored transcript is never modified, so /tree navigation and
  // forking only ever round-trip the true user message.
  pi.on("context", (event, ctx) =>
    runPiBoundary(
      "Pi context",
      runtime,
      () => {
        runtime.ctx = ctx;
        if (!runtime.enabled || !runtime.turnSelection) return;
        const message = event.messages.findLast(isUserMessage);
        if (!message) return;
        if (messageContainsMarker(message)) {
          // Legacy sessions stored a context block inside this message; consume
          // the pending selection instead of stacking another for later calls.
          runtime.turnSelection = undefined;
          if (runtime.attachState === "pending") {
            runtime.attachState = "sent";
            updateIdeUi(runtime, ctx);
          }
          return;
        }

        const text = `${formatEditorContext(runtime.turnSelection)}\n`;
        const placement = readPiConfigContextPlacement({ projectDir: ctx?.cwd ?? runtime.cwd });
        const messages = event.messages.slice();
        messages[messages.indexOf(message)] = mergeIntoUserMessage(message, text, placement);
        if (runtime.attachState === "pending") {
          runtime.attachState = "sent";
          updateIdeUi(runtime, ctx);
        }
        return { messages };
      },
      ctx,
    ),
  );

  // The selection snapshot lives for one agent run; every LLM call in the run
  // re-receives it, and the next run starts from a clean slate.
  pi.on("agent_end", (_event, ctx) =>
    runPiBoundary(
      "Pi agent_end",
      runtime,
      () => {
        runtime.ctx = ctx;
        if (!runtime.turnSelection) return;
        runtime.turnSelection = undefined;
        updateIdeUi(runtime, ctx);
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

type AgentMessage = ContextEvent["messages"][number];

function isUserMessage(message: AgentMessage): message is Extract<AgentMessage, { role: "user" }> {
  return message.role === "user";
}

function messageContainsMarker(message: MergeableUserMessage): boolean {
  const serialized = JSON.stringify(message);
  return (
    serialized.includes(`<${SYSTEM_REMINDER_TAG}><${SELECTED_CONTEXT_MARKER}>`) ||
    serialized.includes(DIAGNOSTIC_CONTEXT_MARKER)
  );
}
