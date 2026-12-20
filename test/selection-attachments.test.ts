import assert from "node:assert/strict";
import test from "node:test";
import { ExtensionRunner, SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerContextHandlers, setLatestSelection } from "../src/pi/context.js";
import { buildStatusText } from "../src/pi/ui.js";
import { createRuntime } from "../src/pi/state.js";

function fixture(sessionManager = SessionManager.inMemory()) {
  const runtime = createRuntime();
  const ctx = { sessionManager, cwd: process.cwd(), hasUI: false, ui: { getEditorText: () => "" } };
  const handlers = new Map<string, (event: unknown, context: typeof ctx) => unknown>();
  registerContextHandlers(
    {
      on: handlers.set.bind(handlers),
      appendEntry: sessionManager.appendCustomEntry.bind(sessionManager),
    } as unknown as ExtensionAPI,
    runtime,
  );
  function emit(type: string, data = {}) {
    return handlers.get(type)?.({ type, ...data }, ctx);
  }
  function submit(prompt: string) {
    emit("before_agent_start", { messageType: "user", prompt });
    const message = {
      role: "user" as const,
      content: [{ type: "text" as const, text: prompt }],
      timestamp: sessionManager.getEntries().length,
    };
    const result = emit("message_end", { message }) as { message: typeof message } | undefined;
    return sessionManager.appendMessage(result?.message ?? message);
  }
  function request() {
    const messages = structuredClone(sessionManager.buildSessionProjection().messages);
    const result = emit("context_with_system", { messages }) as { messages: typeof messages } | undefined;
    return (result?.messages ?? messages).map((m) => JSON.stringify(m));
  }
  function select(filePath: string, text = "") {
    const selection = { start: { line: 0, character: 0 }, end: { line: 0, character: text.length } };
    setLatestSelection(runtime, { source: "vscode", filePath, ranges: text ? [{ text, selection }] : [] });
  }
  function rewind(targetId: string) {
    emit("session_before_tree", { preparation: { targetId } });
    const parent = sessionManager.getEntry(targetId)?.parentId;
    if (parent) sessionManager.branch(parent);
    else sessionManager.resetLeaf();
    emit("session_tree", { newLeafId: parent });
  }
  function runPiContext() {
    const extension = { handlers: new Map(Array.from(handlers, ([name, handler]) => [name, [handler]])) };
    const host = {
      extensions: [extension],
      createContext: () => ctx,
      emitError: ({ error }: { error: string }) => assert.fail(error),
    };
    return ExtensionRunner.prototype.emitContext.call(host, sessionManager.buildSessionProjection().messages);
  }
  return { runtime, emit, submit, request, select, sessionManager, rewind, runPiContext };
}

void test("a later system patch preserves the request prefix including the original attachment", async () => {
  const f = fixture();
  f.sessionManager.appendMessage({ role: "system", content: "base", timestamp: 0 });
  f.select("first.ts");
  f.submit("explain");
  const prefix = await f.runPiContext();
  assert.match(JSON.stringify(prefix[1]), /first\.ts/);

  const patch = { role: "system" as const, content: "additional instructions", timestamp: 3 };
  f.sessionManager.appendMessage(patch);
  f.submit("continue");
  const next = await f.runPiContext();
  assert.deepEqual(next.slice(0, prefix.length), prefix);
  assert.deepEqual(next[prefix.length], patch);
  assert.equal(JSON.stringify(next).match(/<selected-context>/g)?.length, 1);
});

void test("IDE context survives a reload and repeated prompts without changing stored user text", () => {
  const f = fixture();
  f.select("first.ts");
  const id = f.submit("hello");
  assert.match(f.request()[0], /first\.ts/);
  assert.doesNotMatch(JSON.stringify(f.sessionManager.getEntry(id)), /selected-context/);
  const reloaded = fixture(
    SessionManager.inMemory(process.cwd(), undefined, structuredClone(f.sessionManager.getEntries())),
  );
  reloaded.submit("hello");
  const second = reloaded.request();
  assert.match(second[0], /first\.ts/);
  assert.doesNotMatch(second[1], /first\.ts/);
  assert.deepEqual(reloaded.request(), second);
});

void test("tree navigation restores a removable historical attachment, not prompt text", () => {
  const f = fixture();
  f.select("first.ts", "original code");
  const id = f.submit("hello");
  f.request();
  f.rewind(id);
  assert.match(buildStatusText(f.runtime) ?? "", /historical/);
  f.submit("edit");
  assert.match(f.request()[0], /original code/);
  assert.doesNotMatch(buildStatusText(f.runtime) ?? "", /historical/);
  f.rewind(id);
  f.select("second.ts");
  f.submit("edit");
  const result = f.request()[0];
  assert.match(result, /second\.ts/);
  assert.doesNotMatch(result, /first\.ts/);
});

void test("pending changes survive tool calls, custom turns and omitted history", () => {
  const f = fixture();
  f.select("first.ts");
  const id = f.submit("first");
  f.request();
  f.select("second.ts");
  f.emit("before_agent_start", { messageType: "custom" });
  f.sessionManager.appendCustomMessageEntry("diagnostic", "diagnostic", true);
  assert.doesNotMatch(f.request().join(""), /second\.ts/);
  f.sessionManager.appendContextEdit(id, null);
  f.submit("next");
  const request = f.request();
  assert.doesNotMatch(request.join(""), /first\.ts/);
  assert.match(request.at(-1) ?? "", /second\.ts/);
});

void test("a legacy reminder and diagnostic input never get an extra selection", () => {
  const f = fixture();
  f.select("new.ts");
  f.submit("hello<system-reminder><selected-context>old</selected-context></system-reminder>");
  assert.doesNotMatch(f.request()[0], /new\.ts/);
  f.submit("<!-- pi-x-ide/diagnostic-context -->");
  assert.doesNotMatch(f.request()[1], /new\.ts/);
});

void test("changing the selected code at the same coordinates replaces a historical attachment", () => {
  const f = fixture();
  f.select("same.ts", "old");
  const id = f.submit("hello");
  f.request();
  f.rewind(id);
  f.select("same.ts", "new");
  f.submit("hello");
  assert.match(f.request()[0], /new/);
});
