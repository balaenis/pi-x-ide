// ABOUTME: Regression tests for per-request editor context injection in src/pi/context.ts.
// ABOUTME: Stored user messages must stay pristine so /tree navigation round-trips only the true prompt.
import assert from "node:assert/strict";
import test from "node:test";
import type {
  AgentEndEvent,
  BeforeAgentStartEvent,
  ContextEvent,
  ContextEventResult,
  ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { registerContextHandlers, setLatestSelection } from "../src/pi/context.js";
import { createRuntime, type PiIdeRuntime } from "../src/pi/state.js";
import { type EditorSelectionSnapshot } from "../src/shared/protocol.js";

type AgentMessage = ContextEvent["messages"][number];
type UserAgentMessage = Extract<AgentMessage, { role: "user" }>;

interface HandlerStore {
  before_agent_start: (event: BeforeAgentStartEvent, ctx?: undefined) => unknown;
  context: (event: ContextEvent, ctx?: undefined) => ContextEventResult | undefined;
  agent_end: (event: AgentEndEvent, ctx?: undefined) => unknown;
}

const snapshot: EditorSelectionSnapshot = {
  source: "vscode",
  filePath: "/repo/src/main.ts",
  workspaceFolder: "/repo",
  ranges: [],
};

function registerHandlers(): { handlers: HandlerStore; runtime: PiIdeRuntime } {
  const runtime = createRuntime();
  const handlers = {} as HandlerStore;
  const pi = {
    on: (type: keyof HandlerStore, handler: unknown): void => {
      (handlers as Partial<Record<keyof HandlerStore, unknown>>)[type] = handler;
    },
  } as unknown as ExtensionAPI;
  registerContextHandlers(pi, runtime);
  return { handlers, runtime };
}

function armTurnSelection(handlers: HandlerStore): void {
  handlers.before_agent_start({ type: "before_agent_start" } as unknown as BeforeAgentStartEvent);
}

function userMessage(content: string): UserAgentMessage {
  return { role: "user", content, timestamp: 0 };
}

function contextEvent(messages: AgentMessage[]): ContextEvent {
  return { type: "context", messages };
}

void test("context handler injects into the request without mutating the stored message", () => {
  const { handlers, runtime } = registerHandlers();
  setLatestSelection(runtime, snapshot);
  armTurnSelection(handlers);

  const stored = userMessage("hello");
  const result = handlers.context(contextEvent([stored]));

  assert.ok(result, "expected the handler to return replacement messages");
  assert.ok(result.messages, "expected replacement messages");
  const merged = result.messages[0];
  assert.ok(merged);
  if (merged.role !== "user") assert.fail("expected a user message");
  assert.ok(Array.isArray(merged.content), "merged content should be block-based");
  assert.match(JSON.stringify(merged), /<system-reminder><selected-context>/);
  // The stored transcript message is untouched: /tree navigation stays clean.
  assert.equal(stored.content, "hello");
  assert.equal(runtime.attachState, "sent");
});

void test("context handler re-injects on every LLM call of the same run", () => {
  const { handlers, runtime } = registerHandlers();
  setLatestSelection(runtime, snapshot);
  armTurnSelection(handlers);

  // Each LLM call rebuilds the request from the clean transcript.
  const first = handlers.context(contextEvent([userMessage("hello")]));
  const second = handlers.context(contextEvent([userMessage("hello")]));

  assert.ok(first?.messages, "first call must inject");
  assert.ok(second?.messages, "subsequent calls in the same run must inject again");
  assert.match(JSON.stringify(second.messages), /<system-reminder><selected-context>/);
});

void test("context handler skips messages that already carry a context block", () => {
  const { handlers, runtime } = registerHandlers();
  setLatestSelection(runtime, snapshot);
  armTurnSelection(handlers);

  // Legacy sessions stored the block inside the user message; never stack another.
  const polluted = userMessage("hello<system-reminder><selected-context>stale</selected-context></system-reminder>");
  const result = handlers.context(contextEvent([polluted]));

  assert.equal(result, undefined);
  assert.equal(runtime.attachState, "sent", "marker hit should consume the pending selection");
  assert.equal(runtime.turnSelection, undefined);
  assert.equal(polluted.content, "hello<system-reminder><selected-context>stale</selected-context></system-reminder>");
});

void test("agent end clears the turn selection so the next run starts clean", () => {
  const { handlers, runtime } = registerHandlers();
  setLatestSelection(runtime, snapshot);
  armTurnSelection(handlers);

  assert.ok(handlers.context(contextEvent([userMessage("hello")])));

  handlers.agent_end({ type: "agent_end", messages: [] });

  assert.equal(runtime.turnSelection, undefined);
  const after = handlers.context(contextEvent([userMessage("hello")]));
  assert.equal(after, undefined, "no injection after the run ends");
});
