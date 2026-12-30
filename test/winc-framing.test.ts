// ABOUTME: Tests Winc stdio framing and protocol payload parsing.
// ABOUTME: Covers partial reads, multibyte content lengths, extra headers, and malformed input.
import assert from "node:assert/strict";
import test from "node:test";
import { encodeFrame, parseContentLength, WincFrameParser, type WincFrameError } from "../src/winc/framing.js";
import {
  getEditorRequest,
  parseWincGetEditorResult,
  parseWincNotification,
  watchSelectionNotification,
} from "../src/winc/schema.js";

void test("encodes and parses frames with multibyte payloads split at arbitrary byte boundaries", () => {
  const messages = [
    { jsonrpc: "2.0", method: "winc/documentOpened", params: { text: "héllo 😀 世界" } },
    { id: 2, result: null },
  ];
  const bytes = Buffer.concat(messages.map((message) => encodeFrame(message)));
  const parsed: unknown[] = [];
  const errors: WincFrameError[] = [];
  const parser = new WincFrameParser(
    (message) => parsed.push(message),
    (error) => errors.push(error),
  );

  for (let index = 0; index < bytes.length; index += 3) parser.push(bytes.subarray(index, index + 3));

  assert.deepEqual(parsed, messages);
  assert.deepEqual(errors, []);
  const firstHeader = bytes.subarray(0, bytes.indexOf("\r\n\r\n")).toString("ascii");
  assert.equal(firstHeader, `Content-Length: ${Buffer.byteLength(JSON.stringify(messages[0]), "utf8")}`);
});

void test("ignores extra headers and accepts case-insensitive content-length", () => {
  const body = JSON.stringify({ jsonrpc: "2.0", method: "winc/exit", params: {} });
  const frame = Buffer.concat([
    Buffer.from(
      `Content-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n`,
    ),
    Buffer.from(body),
  ]);
  const parsed: unknown[] = [];
  const parser = new WincFrameParser((message) => parsed.push(message));
  parser.push(frame);
  assert.deepEqual(parsed, [{ jsonrpc: "2.0", method: "winc/exit", params: {} }]);
  assert.equal(parseContentLength("Content-Length: 12\r\nX-Test: yes"), 12);
  assert.equal(parseContentLength("Content-Length: nope"), undefined);
  assert.equal(parseContentLength("Content-Length: 1\r\nContent-Length: 2"), undefined);
});

void test("reports invalid JSON bodies and keeps parsing later frames", () => {
  const parsed: unknown[] = [];
  const errors: WincFrameError[] = [];
  const parser = new WincFrameParser(
    (message) => parsed.push(message),
    (error) => errors.push(error),
  );
  parser.push(Buffer.from("Content-Length: 3\r\n\r\n{o}"));
  parser.push(encodeFrame({ jsonrpc: "2.0", method: "winc/exit", params: {} }));
  assert.deepEqual(parsed, [{ jsonrpc: "2.0", method: "winc/exit", params: {} }]);
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.kind, "json");
});

void test("reports a missing Content-Length header and resynchronizes after the next valid frame", () => {
  const parsed: unknown[] = [];
  const errors: WincFrameError[] = [];
  const parser = new WincFrameParser(
    (message) => parsed.push(message),
    (error) => errors.push(error),
  );
  parser.push(Buffer.from("X-Nope: 1\r\n\r\n{}"));
  assert.equal(errors[0]?.kind, "header");
  parser.push(encodeFrame({ ok: true }));
  assert.deepEqual(parsed, [{ ok: true }]);
});

void test("builds Winc requests and notifications with expected shapes", () => {
  assert.deepEqual(watchSelectionNotification(true), {
    jsonrpc: "2.0",
    method: "winc/watchSelection",
    params: { enabled: true },
  });
  assert.deepEqual(getEditorRequest(4, true), {
    jsonrpc: "2.0",
    id: 4,
    method: "winc/getEditor",
    params: { text: true },
  });
});

void test("parses Winc notifications and rejects malformed parameters", () => {
  assert.deepEqual(
    parseWincNotification("winc/selectionChanged", {
      document: 4,
      revision: 17,
      selections: [{ start: { line: 3, column: 1 }, end: { line: 3, column: 8 }, reversed: false }],
      visibleLines: { start: 1, end: 42 },
    }),
    {
      kind: "selectionChanged",
      params: {
        document: 4,
        revision: 17,
        selections: [{ start: { line: 3, column: 1 }, end: { line: 3, column: 8 }, reversed: false }],
      },
    },
  );
  assert.deepEqual(parseWincNotification("winc/selectionChanged", { document: null }), {
    kind: "selectionChanged",
    params: { document: null },
  });
  assert.equal(
    parseWincNotification("winc/selectionChanged", { document: 4, revision: 1, selections: [{ start: {} }] }),
    undefined,
  );
  assert.deepEqual(parseWincNotification("winc/workspaceChanged", null), { kind: "workspaceChanged", workspace: null });
  assert.deepEqual(
    parseWincNotification("winc/documentOpened", {
      document: 1,
      revision: 2,
      name: "a.ts",
      path: "/repo/a.ts",
      remote: null,
      language: "typescript",
      readOnly: false,
      modified: false,
      text: "x",
    }),
    {
      kind: "documentOpened",
      params: { document: 1, revision: 2, name: "a.ts", path: "/repo/a.ts", remote: null, text: "x" },
    },
  );
  assert.equal(
    parseWincNotification("winc/documentChanged", { document: 1, revision: 3, changes: [], baseRevision: 2 })?.kind,
    "documentChanged",
  );
  assert.equal(parseWincNotification("winc/documentChanged", { document: 1, revision: 3, changes: [] }), undefined);
  assert.deepEqual(parseWincNotification("winc/documentSaved", {}), { kind: "ignored", method: "winc/documentSaved" });
});

void test("parses winc/getEditor results", () => {
  assert.deepEqual(
    parseWincGetEditorResult({
      document: 4,
      revision: 17,
      name: "main.rs",
      path: "/work/src/main.rs",
      remote: null,
      language: "rust",
      readOnly: false,
      modified: true,
      selections: [{ start: { line: 3, column: 5 }, end: { line: 3, column: 9 }, reversed: false }],
      text: "hello",
    }),
    {
      document: 4,
      revision: 17,
      name: "main.rs",
      path: "/work/src/main.rs",
      remote: null,
      selections: [{ start: { line: 3, column: 5 }, end: { line: 3, column: 9 }, reversed: false }],
      text: "hello",
    },
  );
  assert.deepEqual(
    parseWincGetEditorResult({
      document: 1,
      revision: 1,
      path: null,
      remote: { host: "h", path: "/r" },
      selections: [],
    }),
    {
      document: 1,
      revision: 1,
      name: undefined,
      path: null,
      remote: { host: "h", path: "/r" },
      selections: [],
      text: undefined,
    },
  );
});
