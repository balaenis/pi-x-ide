// ABOUTME: Exercises the Winc code-plugin bridge through startWincPlugin() with fake Winc stdio.
// ABOUTME: Covers lock lifecycle, selection conversion, resync, attach actions, and shutdown.
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import WebSocket from "ws";
import { AUTH_HEADER, type IdeLockFile } from "../src/shared/protocol.js";
import { EXT_CONFIG_NAME } from "../src/shared/config.js";
import { decodeRawData } from "../src/shared/ws.js";
import { encodeFrame, WincFrameParser } from "../src/winc/framing.js";
import { startWincPlugin, type WincPluginHandle } from "../src/winc/plugin.js";

const TIMEOUT_MS = 3_000;
const POLL_MS = 5;

interface Harness {
  handle: WincPluginHandle;
  lockDir: string;
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  outbound: unknown[];
  frameErrors: string[];
  stderrText: () => string;
  send: (message: unknown) => void;
}

interface PiClient {
  socket: WebSocket;
  messages: string[];
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(POLL_MS);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readLock(path: string): Promise<IdeLockFile> {
  return JSON.parse(await readFile(path, "utf8")) as IdeLockFile;
}

async function waitForLock(
  path: string,
  predicate: (lock: IdeLockFile) => boolean,
  label: string,
): Promise<IdeLockFile> {
  let latest: IdeLockFile | undefined;
  await waitUntil(async () => {
    try {
      latest = await readLock(path);
      return predicate(latest);
    } catch {
      return false;
    }
  }, label);
  return latest!;
}

async function startHarness(
  options: { runningInWindows?: boolean; heartbeatIntervalMs?: number; requestTimeoutMs?: number } = {},
): Promise<Harness> {
  const lockDir = await mkdtemp(join(tmpdir(), "pi-x-ide-winc-lock-"));
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const outbound: unknown[] = [];
  const frameErrors: string[] = [];
  let stderrBuffer = "";
  const parser = new WincFrameParser(
    (message) => outbound.push(message),
    (error) => frameErrors.push(error.message),
  );
  stdout.on("data", (chunk: Buffer) => parser.push(chunk));
  stderr.on("data", (chunk: Buffer) => {
    stderrBuffer += chunk.toString("utf8");
  });
  const handle = await startWincPlugin({
    lockDir,
    stdin,
    stdout,
    stderr,
    pid: 4242,
    runningInWindows: false,
    heartbeatIntervalMs: 50,
    requestTimeoutMs: 500,
    ...options,
  });
  return {
    handle,
    lockDir,
    stdin,
    stdout,
    stderr,
    outbound,
    frameErrors,
    stderrText: () => stderrBuffer,
    send: (message) => stdin.write(encodeFrame(message)),
  };
}

async function closeHarness(harness: Harness): Promise<void> {
  await harness.handle.stop().catch(() => undefined);
  harness.stdin.destroy();
  harness.stdout.destroy();
  harness.stderr.destroy();
  await rm(harness.lockDir, { recursive: true, force: true });
}

function sendInitialize(
  harness: Harness,
  options: { workspace?: { path: string | null; remote?: unknown } | null; folders?: unknown[]; locale?: string } = {},
): void {
  harness.send({
    jsonrpc: "2.0",
    method: "winc/initialize",
    params: {
      protocol: 1,
      version: "0.4.0",
      plugin: "balaenis.pi-x-ide",
      locale: options.locale ?? "en-US",
      workspace: options.workspace === undefined ? { path: "/repo", remote: null } : options.workspace,
      folders: options.folders ?? [],
      capabilities: {
        notifications: ["winc/watchSelection", "winc/notify"],
        events: ["winc/selectionChanged", "winc/activeEditorChanged", "winc/documentOpened"],
        requests: ["winc/getEditor"],
      },
    },
  });
}

async function waitForOutbound(
  harness: Harness,
  predicate: (message: Record<string, unknown>) => boolean,
  from = 0,
  timeoutMs = TIMEOUT_MS,
): Promise<{ message: Record<string, unknown>; index: number }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (let index = from; index < harness.outbound.length; index += 1) {
      const candidate = harness.outbound[index];
      if (typeof candidate === "object" && candidate !== null && !Array.isArray(candidate)) {
        const record = candidate as Record<string, unknown>;
        if (predicate(record)) return { message: record, index };
      }
    }
    await delay(POLL_MS);
  }
  throw new Error(`Timed out waiting for plugin output; got ${JSON.stringify(harness.outbound)}`);
}

function connect(port: number, token: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { [AUTH_HEADER]: token } });
    const timeout = setTimeout(() => {
      cleanup();
      socket.close();
      reject(new Error(`Timed out connecting to Winc plugin on port ${port}`));
    }, 2_000);
    const onOpen = () => {
      cleanup();
      resolve(socket);
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      clearTimeout(timeout);
      socket.off("open", onOpen);
      socket.off("error", onError);
    };
    socket.once("open", onOpen);
    socket.once("error", onError);
  });
}

async function connectPi(harness: Harness): Promise<PiClient> {
  const lock = await waitForLock(harness.handle.lockFilePath, () => true, "Winc lock file");
  const socket = await connect(lock.port, lock.authToken);
  const messages: string[] = [];
  socket.on("message", (raw) => messages.push(decodeRawData(raw)));
  socket.send(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: 1, client: { name: EXT_CONFIG_NAME, version: "test" }, cwd: "/repo" },
    }),
  );
  await waitForWs(messages, (message) => message.id === 1);
  return { socket, messages };
}

async function waitForWs(
  messages: string[],
  predicate: (message: Record<string, unknown>) => boolean,
  from = 0,
  timeoutMs = TIMEOUT_MS,
): Promise<{ message: Record<string, unknown>; index: number }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (let index = from; index < messages.length; index += 1) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(messages[index]);
      } catch {
        continue;
      }
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        if (predicate(record)) return { message: record, index };
      }
    }
    await delay(POLL_MS);
  }
  throw new Error(`Timed out waiting for WebSocket message; got ${messages.join("\n")}`);
}

function sendActiveEditor(harness: Harness, document: number, path: string | null, revision = 1): void {
  harness.send({
    jsonrpc: "2.0",
    method: "winc/activeEditorChanged",
    params: {
      document,
      revision,
      name: path?.split("/").at(-1) ?? "",
      path,
      remote: null,
      language: "typescript",
      readOnly: false,
      modified: false,
    },
  });
}

function sendSelection(
  harness: Harness,
  document: number,
  revision: number,
  selections: Array<{
    start: { line: number; column: number };
    end: { line: number; column: number };
  }>,
): void {
  harness.send({
    jsonrpc: "2.0",
    method: "winc/selectionChanged",
    params: { document, revision, selections, visibleLines: { start: 1, end: 20 } },
  });
}

void test("initializes, writes a winc lock file, and streams UTF-16 selection snapshots", async () => {
  const harness = await startHarness({ runningInWindows: true });
  let client: PiClient | undefined;
  try {
    assert.equal(await pathExists(harness.handle.lockFilePath), false);
    sendInitialize(harness, { folders: [{ path: "/other", remote: null }] });

    const watch = (await waitForOutbound(harness, (message) => message.method === "winc/watchSelection", 0)) as {
      message: { jsonrpc: string; params: { enabled: boolean } };
      index: number;
    };
    assert.deepEqual(watch.message, {
      jsonrpc: "2.0",
      method: "winc/watchSelection",
      params: { enabled: true },
    });

    const lock = await waitForLock(harness.handle.lockFilePath, () => true, "Winc lock file");
    assert.equal(lock.version, 1);
    assert.equal(lock.ide, "winc");
    assert.equal(lock.name, "Winc");
    assert.equal(lock.transport, "ws");
    assert.equal(lock.host, "127.0.0.1");
    assert.ok(lock.port > 0);
    assert.match(lock.authToken, /^[a-f0-9]{64}$/);
    assert.deepEqual(lock.workspaceFolders, ["/repo", "/other"]);
    assert.equal(lock.pid, 4242);
    assert.equal(lock.runningInWindows, true);

    client = await connectPi(harness);
    const init = await waitForWs(client.messages, (message) => message.id === 1);
    assert.deepEqual((init.message as { result?: unknown }).result, {
      protocolVersion: 1,
      server: { name: "Winc", ide: "winc" },
    });
    const initialClear = await waitForWs(client.messages, (message) => message.method === "selection_cleared");
    assert.deepEqual((initialClear.message as { params: { source: string; reason: string } }).params.source, "winc");
    assert.equal((initialClear.message as { params: { reason: string } }).params.reason, "no-active-editor");

    const text = 'const x = 1;\nconst emoji = "😀";\n';
    sendActiveEditor(harness, 7, "/repo/src/main.ts");
    harness.send({
      jsonrpc: "2.0",
      method: "winc/documentOpened",
      params: {
        document: 7,
        revision: 1,
        name: "main.ts",
        path: "/repo/src/main.ts",
        remote: null,
        language: "typescript",
        readOnly: false,
        modified: false,
        text,
      },
    });
    sendSelection(harness, 7, 1, [{ start: { line: 1, column: 7 }, end: { line: 1, column: 8 } }]);

    const firstSelection = await waitForWs(client.messages, (message) => message.method === "selection_changed");
    const firstParams = firstSelection.message as {
      method: string;
      params: {
        source: string;
        filePath: string;
        workspaceFolder?: string;
        ranges: Array<{
          text: string;
          selection: { start: { line: number; character: number }; end: { line: number; character: number } };
        }>;
      };
    };
    assert.equal(firstParams.params.source, "winc");
    assert.equal(firstParams.params.filePath, "/repo/src/main.ts");
    assert.equal(firstParams.params.workspaceFolder, "/repo");
    assert.deepEqual(firstParams.params.ranges, [
      { text: "x", selection: { start: { line: 0, character: 6 }, end: { line: 0, character: 7 } } },
    ]);

    sendSelection(harness, 7, 1, [{ start: { line: 2, column: 16 }, end: { line: 2, column: 17 } }]);
    const emojiSelection = await waitForWs(
      client.messages,
      (message) => message.method === "selection_changed",
      firstSelection.index + 1,
    );
    assert.deepEqual(
      (emojiSelection.message as { params: { ranges: Array<{ text: string; selection: unknown }> } }).params.ranges,
      [{ text: "😀", selection: { start: { line: 1, character: 15 }, end: { line: 1, character: 17 } } }],
    );

    harness.send({
      jsonrpc: "2.0",
      method: "winc/documentChanged",
      params: {
        document: 7,
        revision: 2,
        modified: true,
        baseRevision: 1,
        changes: [{ start: { line: 1, column: 7 }, end: { line: 1, column: 8 }, text: "count" }],
      },
    });
    sendSelection(harness, 7, 2, [{ start: { line: 1, column: 7 }, end: { line: 1, column: 12 } }]);
    const changedSelection = await waitForWs(
      client.messages,
      (message) => message.method === "selection_changed",
      emojiSelection.index + 1,
    );
    assert.deepEqual(
      (changedSelection.message as { params: { ranges: Array<{ text: string; selection: unknown }> } }).params.ranges,
      [{ text: "count", selection: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } } }],
    );

    sendSelection(harness, 7, 2, [{ start: { line: 1, column: 7 }, end: { line: 1, column: 7 } }]);
    const cursorOnly = await waitForWs(
      client.messages,
      (message) => message.method === "selection_changed",
      changedSelection.index + 1,
    );
    assert.deepEqual((cursorOnly.message as { params: { ranges: unknown[] } }).params.ranges, []);

    const countBeforeDuplicate = client.messages.length;
    sendSelection(harness, 7, 2, [{ start: { line: 1, column: 7 }, end: { line: 1, column: 7 } }]);
    await delay(80);
    assert.equal(client.messages.length, countBeforeDuplicate);

    harness.send({ jsonrpc: "2.0", method: "winc/activeEditorChanged", params: { document: null } });
    await waitForWs(client.messages, (message) => message.method === "selection_cleared", cursorOnly.index + 1);

    const lockPath = harness.handle.lockFilePath;
    await harness.handle.stop();
    assert.equal(await pathExists(lockPath), false);
  } finally {
    client?.socket.close();
    await closeHarness(harness);
  }
});

void test("refreshes lock workspace folders and recreates a deleted lock", async () => {
  const harness = await startHarness();
  try {
    sendInitialize(harness);
    await waitForOutbound(harness, (message) => message.method === "winc/watchSelection");
    const initial = await waitForLock(harness.handle.lockFilePath, () => true, "initial lock");
    assert.deepEqual(initial.workspaceFolders, ["/repo"]);

    await unlink(harness.handle.lockFilePath);
    const restored = await waitForLock(
      harness.handle.lockFilePath,
      (lock) => lock.port === initial.port && lock.authToken === initial.authToken,
      "restored lock",
    );
    assert.equal(restored.createdAt, initial.createdAt);
    assert.equal(restored.ide, "winc");
    assert.deepEqual(restored.workspaceFolders, ["/repo"]);

    harness.send({ jsonrpc: "2.0", method: "winc/workspaceChanged", params: { path: "/next", remote: null } });
    await waitForLock(
      harness.handle.lockFilePath,
      (lock) => lock.workspaceFolders.join("\n") === "/next",
      "workspace update",
    );

    harness.send({
      jsonrpc: "2.0",
      method: "winc/foldersChanged",
      params: { folders: [{ path: "/extra", remote: null }] },
    });
    const withExtra = await waitForLock(
      harness.handle.lockFilePath,
      (lock) => lock.workspaceFolders.join("\n") === "/next\n/extra",
      "folders update",
    );
    assert.equal(withExtra.createdAt, initial.createdAt);

    harness.send({ jsonrpc: "2.0", method: "winc/workspaceChanged", params: null });
    await waitForLock(
      harness.handle.lockFilePath,
      (lock) => lock.workspaceFolders.join("\n") === "/extra",
      "workspace removal",
    );

    harness.send({
      jsonrpc: "2.0",
      method: "winc/foldersChanged",
      params: { folders: [{ path: null, remote: { host: "dev", path: "/remote" } }] },
    });
    await waitUntil(async () => !(await pathExists(harness.handle.lockFilePath)), "lock removal");
    assert.equal(await pathExists(harness.handle.lockFilePath), false);

    harness.send({ jsonrpc: "2.0", method: "winc/workspaceChanged", params: { path: "/back", remote: null } });
    await waitForLock(
      harness.handle.lockFilePath,
      (lock) => lock.workspaceFolders.join("\n") === "/back",
      "lock recreation",
    );
  } finally {
    await closeHarness(harness);
  }
});

void test("does not advertise a lock for a remote-only workspace", async () => {
  const harness = await startHarness();
  try {
    sendInitialize(harness, { workspace: { path: null, remote: { host: "dev", path: "/work" } }, folders: [] });
    await waitForOutbound(harness, (message) => message.method === "winc/watchSelection");
    await delay(80);
    assert.equal(await pathExists(harness.handle.lockFilePath), false);

    harness.send({ jsonrpc: "2.0", method: "winc/workspaceChanged", params: { path: "/repo", remote: null } });
    const lock = await waitForLock(harness.handle.lockFilePath, () => true, "local lock");
    assert.deepEqual(lock.workspaceFolders, ["/repo"]);
  } finally {
    await closeHarness(harness);
  }
});

void test("resynchronizes missing text with winc/getEditor and answers host requests", async () => {
  const harness = await startHarness();
  let client: PiClient | undefined;
  try {
    sendInitialize(harness);
    await waitForOutbound(harness, (message) => message.method === "winc/watchSelection");
    client = await connectPi(harness);

    const selection = [{ start: { line: 1, column: 1 }, end: { line: 1, column: 6 } }];
    sendActiveEditor(harness, 9, "/repo/a.ts", 5);
    sendSelection(harness, 9, 5, selection);

    const request = await waitForOutbound(
      harness,
      (message) => message.method === "winc/getEditor" && typeof message.id === "number",
    );
    assert.deepEqual(request.message.params, { text: true });
    harness.send({
      jsonrpc: "2.0",
      id: request.message.id,
      result: {
        document: 9,
        revision: 5,
        name: "a.ts",
        path: "/repo/a.ts",
        remote: null,
        language: "typescript",
        readOnly: false,
        modified: false,
        selections: selection,
        text: "hello\nworld\n",
      },
    });
    const synced = await waitForWs(client.messages, (message) => message.method === "selection_changed");
    assert.equal((synced.message as { params: { filePath: string } }).params.filePath, "/repo/a.ts");
    assert.deepEqual((synced.message as { params: { ranges: unknown[] } }).params.ranges, [
      { text: "hello", selection: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } } },
    ]);

    harness.send({ jsonrpc: "2.0", id: 77, method: "winc/format", params: {} });
    const hostReply = await waitForOutbound(harness, (message) => message.id === 77);
    assert.deepEqual(hostReply.message, {
      jsonrpc: "2.0",
      id: 77,
      error: { code: -32601, message: "Method not found" },
    });

    const secondSelection = [{ start: { line: 1, column: 1 }, end: { line: 1, column: 4 } }];
    sendActiveEditor(harness, 10, "/repo/b.ts", 1);
    sendSelection(harness, 10, 1, secondSelection);
    const failingRequest = await waitForOutbound(
      harness,
      (message) => message.method === "winc/getEditor" && message.id !== request.message.id,
      request.index + 1,
    );
    harness.send({
      jsonrpc: "2.0",
      id: failingRequest.message.id,
      error: { code: -32001, message: "Document too large" },
    });
    await waitUntil(() => harness.stderrText().includes("winc/getEditor failed: Winc error -32001"), "stderr error");
    const fallback = await waitForWs(
      client.messages,
      (message) => message.method === "selection_changed",
      synced.index + 1,
    );
    assert.equal((fallback.message as { params: { filePath: string } }).params.filePath, "/repo/b.ts");
    assert.deepEqual((fallback.message as { params: { ranges: unknown[] } }).params.ranges, []);

    harness.send({
      jsonrpc: "2.0",
      method: "winc/documentOpened",
      params: {
        document: 10,
        revision: 1,
        name: "b.ts",
        path: "/repo/b.ts",
        remote: null,
        language: "typescript",
        readOnly: false,
        modified: false,
        text: "abcdef\n",
      },
    });
    const recovered = await waitForWs(
      client.messages,
      (message) => message.method === "selection_changed",
      fallback.index + 1,
    );
    assert.equal((recovered.message as { params: { filePath: string } }).params.filePath, "/repo/b.ts");
    assert.deepEqual(
      (recovered.message as { params: { ranges: Array<{ text: string }> } }).params.ranges.map((range) => range.text),
      ["abc"],
    );

    harness.send({ jsonrpc: "2.0", method: "winc/selectionChanged", params: { document: "bad" } });
    await waitUntil(() => harness.stderrText().includes("ignored malformed winc/selectionChanged"), "malformed log");
  } finally {
    client?.socket.close();
    await closeHarness(harness);
  }
});

void test("attaches the current selection through a winc/action and reports missing files", async () => {
  const harness = await startHarness();
  let client: PiClient | undefined;
  try {
    sendInitialize(harness);
    await waitForOutbound(harness, (message) => message.method === "winc/watchSelection");
    client = await connectPi(harness);

    sendActiveEditor(harness, 5, "/repo/src/a.ts", 2);
    const selection = [{ start: { line: 2, column: 1 }, end: { line: 2, column: 4 } }];
    harness.send({
      jsonrpc: "2.0",
      method: "winc/documentOpened",
      params: {
        document: 5,
        revision: 2,
        name: "a.ts",
        path: "/repo/src/a.ts",
        remote: null,
        language: "typescript",
        readOnly: false,
        modified: false,
        text: "one\ntwo\nthree\n",
      },
    });
    harness.send({
      jsonrpc: "2.0",
      method: "winc/action",
      params: { action: "attach", context: { source: "key", target: "editor", path: "/repo/src/a.ts", remote: null } },
    });

    const request = await waitForOutbound(
      harness,
      (message) => message.method === "winc/getEditor" && typeof message.id === "number",
    );
    assert.deepEqual(request.message.params, { text: true });
    harness.send({
      jsonrpc: "2.0",
      id: request.message.id,
      result: {
        document: 5,
        revision: 2,
        name: "a.ts",
        path: "/repo/src/a.ts",
        remote: null,
        language: "typescript",
        readOnly: false,
        modified: false,
        selections: selection,
        text: "one\ntwo\nthree\n",
      },
    });

    const mentioned = await waitForWs(client.messages, (message) => message.method === "at_mentioned");
    const params = (mentioned.message as { params: Record<string, unknown> }).params;
    assert.equal(params.source, "winc");
    assert.equal(params.filePath, "/repo/src/a.ts");
    assert.equal(params.workspaceFolder, "/repo");
    assert.equal(params.rangeText, "@src/a.ts#L2");
    assert.equal(typeof params.receivedAt, "number");
    assert.deepEqual(params.ranges, [
      { text: "two", selection: { start: { line: 1, character: 0 }, end: { line: 1, character: 3 } } },
    ]);

    harness.send({
      jsonrpc: "2.0",
      method: "winc/action",
      params: { action: "attach", context: { source: "menu", target: "editor" } },
    });
    const emptyRequest = await waitForOutbound(
      harness,
      (message) => message.method === "winc/getEditor" && message.id !== request.message.id,
      request.index + 1,
    );
    harness.send({ jsonrpc: "2.0", id: emptyRequest.message.id, result: null });
    const notice = await waitForOutbound(harness, (message) => message.method === "winc/notify");
    assert.deepEqual(notice.message.params, {
      message: "Open a saved file in the workspace before attaching to Pi.",
    });
    await delay(50);
    const mentions = client.messages
      .map((raw) => JSON.parse(raw) as { method?: string })
      .filter((message) => message.method === "at_mentioned");
    assert.equal(mentions.length, 1);
  } finally {
    client?.socket.close();
    await closeHarness(harness);
  }
});
