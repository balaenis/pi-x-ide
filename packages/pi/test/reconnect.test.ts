// ABOUTME: Covers CLI reconnect limits and the Effect boundary around Pi runtime failures.
// ABOUTME: Keeps core WebSocket protocol tests in the repository root suite.
import assert from "node:assert/strict";
import test from "node:test";
import * as Effect from "effect/Effect";
import { runPiEffect } from "../src/effect-boundary.js";
import {
  formatReconnectLimitMessage,
  MAX_RECONNECT_ATTEMPTS,
  RECONNECT_DELAY_MS,
  recordReconnectAttempt,
  resetReconnectState,
  scheduleReconnect,
  stopReconnectScheduling,
} from "../src/reconnect.js";
import { createRuntime } from "../src/state.js";
import { formatExtensionError, setExtensionErrorReporter } from "../../../src/shared/errors.js";
import type { LockFileCandidate } from "../../../src/shared/protocol.js";

void test("runPiEffect contains failures and updates runtime error status", async () => {
  const runtime = createRuntime();
  const messages: string[] = [];
  setExtensionErrorReporter((scope, error) => {
    messages.push(formatExtensionError(scope, error));
  });
  try {
    const failed = await runPiEffect("pi-effect-fail", runtime, Effect.fail(new Error("boom")));
    assert.equal(failed, undefined);
    assert.equal(runtime.connectionStatus, "error");
    assert.match(runtime.connectionMessage ?? "", /pi-effect-fail: boom/);
    assert.ok(messages.some((message) => message.includes("pi-effect-fail") && message.includes("boom")));

    const ok = await runPiEffect("pi-effect-ok", runtime, Effect.succeed(7));
    assert.equal(ok, 7);
  } finally {
    setExtensionErrorReporter(undefined);
  }
});

void test("caps reconnect attempts at three per candidate", () => {
  const runtime = createRuntime();
  const candidate = createCandidate({ port: 41001 });

  assert.equal(recordReconnectAttempt(runtime, candidate), 1);
  assert.equal(recordReconnectAttempt(runtime, candidate), 2);
  assert.equal(recordReconnectAttempt(runtime, candidate), MAX_RECONNECT_ATTEMPTS);
  assert.equal(recordReconnectAttempt(runtime, candidate), undefined);
  assert.match(formatReconnectLimitMessage(candidate), /after 3 attempts/);

  const nextCandidate = createCandidate({ port: 41002 });
  assert.equal(recordReconnectAttempt(runtime, nextCandidate), 1);

  resetReconnectState(runtime);
  assert.equal(recordReconnectAttempt(runtime, candidate), 1);
});

void test("scheduleReconnect fiber lifecycle respects stop, disable, and generation", async () => {
  assert.equal(RECONNECT_DELAY_MS, 2_000);

  const runtime = createRuntime();
  runtime.sessionGeneration = 1;
  let calls = 0;
  const bump = () => {
    calls += 1;
    return Promise.resolve();
  };
  scheduleReconnect(runtime, bump);
  assert.ok(runtime.reconnectFiber);
  // Second schedule while fiber is active is a no-op.
  scheduleReconnect(runtime, bump);
  assert.equal(runtime.reconnectAttempts, 1);

  stopReconnectScheduling(runtime);
  assert.equal(runtime.reconnectFiber, undefined);
  await sleep(50);
  assert.equal(calls, 0);

  // Disabled runtime never schedules.
  runtime.enabled = false;
  scheduleReconnect(runtime, bump);
  assert.equal(runtime.reconnectFiber, undefined);
  runtime.enabled = true;

  // Generation bump after schedule cancels work via interrupt path.
  let observedGeneration: number | undefined;
  scheduleReconnect(runtime, (scheduledGeneration) => {
    observedGeneration = scheduledGeneration;
    calls += 1;
    return Promise.resolve();
  });
  assert.ok(runtime.reconnectFiber);
  runtime.sessionGeneration += 1;
  stopReconnectScheduling(runtime);
  assert.equal(runtime.reconnectFiber, undefined);
  assert.equal(calls, 0);
  assert.equal(observedGeneration, undefined);

  // Exhausted attempts set error status without creating a fiber.
  resetReconnectState(runtime);
  runtime.currentCandidate = createCandidate({ port: 41003 });
  assert.equal(recordReconnectAttempt(runtime, runtime.currentCandidate), 1);
  assert.equal(recordReconnectAttempt(runtime, runtime.currentCandidate), 2);
  assert.equal(recordReconnectAttempt(runtime, runtime.currentCandidate), 3);
  scheduleReconnect(runtime, bump);
  assert.equal(runtime.reconnectFiber, undefined);
  assert.equal(runtime.connectionStatus, "error");
  assert.match(runtime.connectionMessage ?? "", /after 3 attempts/);
  assert.equal(calls, 0);
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createCandidate(overrides: Partial<LockFileCandidate["lock"]> = {}): LockFileCandidate {
  return {
    path: "/tmp/pi-x-ide-stalled.lock",
    mtimeMs: Date.now(),
    matchLength: 1,
    workspaceFolder: "/repo",
    lock: {
      version: 1,
      ide: "nvim",
      name: "Neovim",
      transport: "ws",
      host: "127.0.0.1",
      port: 41000,
      authToken: "token",
      workspaceFolders: ["/repo"],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...overrides,
    },
  };
}
