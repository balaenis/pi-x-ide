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

void test("warm requests and new attachments avoid full session scans", (t) => {
  const f = fixture();
  f.submit("no attachment");
  const sm = f.sessionManager;
  const input = { messages: structuredClone(sm.buildSessionProjection().messages) };
  f.emit("context_with_system", input);
  const entries = t.mock.method(sm, "getEntries");
  const branch = t.mock.method(sm, "getBranch");
  const send = () => f.emit("context_with_system", input) as typeof input | undefined;
  assert.equal(send(), undefined);
  sm.appendCustomEntry("other", {});
  assert.equal(send(), undefined);
  f.select("delta.ts");
  f.emit("before_agent_start", { messageType: "user", prompt: "next" });
  const user = { role: "user" as const, content: "next", timestamp: 42 };
  sm.appendMessage(user);
  input.messages.push(user);
  assert.match(JSON.stringify(send()?.messages), /delta\.ts/);
  assert.match(JSON.stringify(send()?.messages), /delta\.ts/);
  assert.equal(entries.mock.callCount(), 0);
  assert.equal(branch.mock.callCount(), 0);
});

void test("repeated tree navigation looks up attachments across branches without rescanning the session", (t) => {
  const f = fixture();
  f.select("first.ts");
  const first = f.submit("one");
  f.request();
  f.rewind(first);
  f.select("second.ts");
  const second = f.submit("two");
  f.request();
  const entries = t.mock.method(f.sessionManager, "getEntries");
  f.rewind(first);
  assert.match(buildStatusText(f.runtime) ?? "", /first\.ts/);
  f.rewind(second);
  assert.match(buildStatusText(f.runtime) ?? "", /second\.ts/);
  assert.equal(entries.mock.callCount(), 0);
});

void test("starting a new session discards pending historical attachments", () => {
  const f = fixture();
  f.select("previous.ts");
  const id = f.submit("first");
  f.request();
  f.rewind(id);
  f.sessionManager.newSession();
  f.emit("session_start", { reason: "new" });
  f.submit("first");
  assert.doesNotMatch(f.request()[0], /previous\.ts/);
});

void test("compaction and context edits only replay attachments in Pi's current projection", () => {
  const f = fixture();
  f.select("old.ts");
  f.submit("discard");
  f.request();
  f.select("kept.ts");
  const kept = f.submit("keep");
  f.request();
  f.sessionManager.appendCompaction("summary", kept, 100);
  f.emit("session_compact");
  const compacted = f.request();
  assert.doesNotMatch(compacted.join(""), /old\.ts/);
  assert.match(compacted.at(-1) ?? "", /kept\.ts/);
  f.sessionManager.appendContextEdit(kept, { content: "edited" });
  const edited = f.request().at(-1) ?? "";
  assert.match(edited, /edited/);
  assert.match(edited, /kept\.ts/);
  f.sessionManager.appendContextEdit(kept, null);
  assert.doesNotMatch(f.request().join(""), /kept\.ts/);
});

void test("a branch change without a tree event cannot transfer an attachment to an identical prompt", () => {
  const f = fixture();
  f.select("only-here.ts");
  const id = f.submit("same");
  const original = f.sessionManager.getEntry(id);
  assert.ok(original?.type === "message" && original.message.role === "user");
  assert.match(f.request()[0], /only-here/);
  const leaf = f.sessionManager.getLeafId();
  assert.ok(leaf);
  f.sessionManager.resetLeaf();
  f.sessionManager.appendMessage(structuredClone(original.message));
  assert.doesNotMatch(f.request()[0], /only-here/);
  f.sessionManager.branch(leaf);
  assert.match(f.request()[0], /only-here/);
});

void test("changed or ambiguous request messages cause no attachment or replacement array", () => {
  const f = fixture();
  f.select("original.ts");
  f.submit("hello");
  f.request();
  const [user] = f.sessionManager.buildSessionProjection().messages;
  assert.equal(f.emit("context_with_system", { messages: [user, user] }), undefined);
  assert.equal(f.emit("context_with_system", { messages: [{ ...user, content: "other" }] }), undefined);
  assert.match(f.request()[0], /original\.ts/);
});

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
