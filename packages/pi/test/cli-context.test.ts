// ABOUTME: Covers CLI selection context, safety reporting, and IDE status UI.
// ABOUTME: Leaves shared protocol, config, and discovery tests in the root suite.
import assert from "node:assert/strict";
import test from "node:test";
import { clearLatestSelection, mergeIntoUserMessage, setLatestSelection } from "../src/context.js";
import { bindPiUiContext, flushPendingPiErrors, installPiErrorReporter, notifyPiError } from "../src/safety.js";
import { createRuntime } from "../src/state.js";
import { updateIdeUi } from "../src/ui.js";
import { visibleWidth } from "../../../src/shared/display-width.js";
import { formatExtensionError, logExtensionError, setExtensionErrorReporter } from "../../../src/shared/errors.js";
import type { EditorSelectionSnapshot } from "../../../src/shared/protocol.js";

const snapshot: EditorSelectionSnapshot = {
  source: "vscode",
  filePath: "/repo/src/main.ts",
  workspaceFolder: "/repo",
  ranges: [
    {
      text: "const x = 1;",
      selection: {
        start: { line: 9, character: 0 },
        end: { line: 19, character: 12 },
      },
    },
  ],
};

function captureExtensionErrors(action: () => void): string[] {
  const messages: string[] = [];
  setExtensionErrorReporter((scope, error) => {
    messages.push(formatExtensionError(scope, error));
  });
  try {
    action();
  } finally {
    setExtensionErrorReporter(undefined);
  }
  return messages;
}

void test("merges editor context before the prompt by default", () => {
  const merged = mergeIntoUserMessage({ role: "user", content: "hello" }, "<reminder>\n");
  assert.deepEqual(merged.content, [
    { type: "text", text: "<reminder>\n" },
    { type: "text", text: "hello" },
  ]);
});

void test("merges editor context after the prompt when placement is append", () => {
  const message: { role: "user"; content: { type: "text"; text: string }[] } = {
    role: "user",
    content: [{ type: "text", text: "hello" }],
  };
  const merged = mergeIntoUserMessage(message, "<reminder>\n", "append");
  assert.deepEqual(merged.content, [
    { type: "text", text: "hello" },
    { type: "text", text: "<reminder>\n" },
  ]);
});

void test("clears stale editor selection state", () => {
  const runtime = createRuntime();
  setLatestSelection(runtime, snapshot);

  assert.equal(runtime.latestSelection, snapshot);
  assert.equal(runtime.attachState, "pending");

  clearLatestSelection(runtime);

  assert.equal(runtime.latestSelection, undefined);
  assert.equal(runtime.latestSelectionKey, undefined);
  assert.equal(runtime.turnSelection, undefined);
  assert.equal(runtime.attachState, "idle");
});

void test("ignores stale extension ctx while updating selection UI", () => {
  const runtime = createRuntime();
  runtime.ctx = {
    get hasUI(): boolean {
      throw new Error("This extension ctx is stale after session replacement or reload.");
    },
  } as NonNullable<typeof runtime.ctx>;

  const errors = captureExtensionErrors(() => {
    assert.doesNotThrow(() => setLatestSelection(runtime, snapshot));
  });
  assert.equal(runtime.latestSelection, snapshot);
  assert.equal(runtime.attachState, "pending");
  assert.equal(errors.length, 0);
});

void test("notifyPiError uses pi ui.notify and skips stale ctx", () => {
  const notifications: Array<{ message: string; type?: string }> = [];
  const ctx = {
    hasUI: true,
    ui: {
      notify: (message: string, type?: string) => {
        notifications.push({ message, type });
      },
    },
  } as unknown as NonNullable<ReturnType<typeof createRuntime>["ctx"]>;

  notifyPiError("demo scope", new Error("boom"), ctx);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0]?.type, "error");
  assert.match(notifications[0]?.message ?? "", /\[pi-x-ide\] demo scope: boom/);

  notifyPiError("stale scope", new Error("This extension ctx is stale after session replacement or reload."), ctx);
  assert.equal(notifications.length, 1, "stale ctx errors must not notify");
});

void test("installPiErrorReporter queues until bindPiUiContext can notify", () => {
  const notifications: Array<{ message: string; type?: string }> = [];
  const runtime = createRuntime();
  installPiErrorReporter(runtime);

  try {
    logExtensionError("preload scope", new Error("preload-boom"));
    assert.equal(notifications.length, 0);
    assert.equal(runtime.pendingExtensionErrors.length, 1);
    assert.equal(runtime.pendingExtensionErrors[0]?.scope, "preload scope");

    // Stale errors must never enter the deferred queue.
    logExtensionError("stale scope", new Error("This extension ctx is stale after session replacement or reload."));
    assert.equal(runtime.pendingExtensionErrors.length, 1);

    const ctx = {
      hasUI: true,
      ui: {
        notify: (message: string, type?: string) => {
          notifications.push({ message, type });
        },
      },
    } as unknown as NonNullable<typeof runtime.ctx>;

    bindPiUiContext(runtime, ctx);
    assert.equal(runtime.pendingExtensionErrors.length, 0);
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0]?.type, "error");
    assert.match(notifications[0]?.message ?? "", /\[pi-x-ide\] preload scope: preload-boom/);

    // With ctx bound, subsequent reports deliver immediately.
    logExtensionError("live scope", new Error("live-boom"));
    assert.equal(notifications.length, 2);
    assert.match(notifications[1]?.message ?? "", /\[pi-x-ide\] live scope: live-boom/);
    assert.equal(runtime.pendingExtensionErrors.length, 0);

    // Manual flush is a no-op when the queue is empty.
    flushPendingPiErrors(runtime);
    assert.equal(notifications.length, 2);
  } finally {
    setExtensionErrorReporter(undefined);
  }
});

void test("logs non-stale extension ctx errors while updating selection UI", () => {
  const runtime = createRuntime();
  runtime.ctx = {
    get hasUI(): boolean {
      throw new Error("unexpected UI failure");
    },
  } as NonNullable<typeof runtime.ctx>;

  const errors = captureExtensionErrors(() => {
    assert.doesNotThrow(() => setLatestSelection(runtime, snapshot));
  });
  assert.equal(runtime.latestSelection, snapshot);
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? "", /read active Pi UI context: unexpected UI failure/);
});

void test("logs IDE widget render errors without throwing", () => {
  const runtime = createRuntime();
  runtime.connectionStatus = "connected";
  let widgetFactory:
    | ((
        tui: { requestRender: () => void },
        theme: { fg: (color: string, text: string) => string },
      ) => { render: (width: number) => string[]; invalidate: () => void; dispose: () => void })
    | undefined;
  const ctx = {
    cwd: "/repo",
    hasUI: true,
    ui: {
      setWidget: (_id: string, factory: typeof widgetFactory) => {
        widgetFactory = factory;
      },
      setStatus: () => {},
    },
  } as unknown as NonNullable<typeof runtime.ctx>;

  updateIdeUi(runtime, ctx, "widget");
  if (!widgetFactory) assert.fail("widget factory was not registered");
  const widget = widgetFactory(
    { requestRender: () => undefined },
    {
      fg: () => {
        throw new Error("theme failure");
      },
    },
  );

  const errors = captureExtensionErrors(() => {
    assert.deepEqual(widget.render(10), []);
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? "", /render IDE UI widget: theme failure/);
});

void test("truncates IDE widget output by terminal cell width", () => {
  const runtime = createRuntime();
  runtime.connectionStatus = "connected";
  setLatestSelection(runtime, {
    ...snapshot,
    filePath: `/repo/${"한글".repeat(80)}.ts`,
    ranges: [],
  });

  let widgetFactory:
    | ((
        tui: { requestRender: () => void },
        theme: { fg: (color: string, text: string) => string },
      ) => { render: (width: number) => string[]; invalidate: () => void; dispose: () => void })
    | undefined;
  const ctx = {
    cwd: "/repo",
    hasUI: true,
    ui: {
      setWidget: (_id: string, factory: typeof widgetFactory) => {
        widgetFactory = factory;
      },
      setStatus: () => {},
    },
  } as unknown as NonNullable<typeof runtime.ctx>;

  updateIdeUi(runtime, ctx, "widget");
  if (!widgetFactory) assert.fail("widget factory was not registered");
  const widget = widgetFactory({ requestRender: () => undefined }, { fg: (_color, text) => text });
  const [line] = widget.render(106);

  assert.ok(line);
  assert.ok(visibleWidth(`${"한글".repeat(80)}.ts`) > 106);
  assert.ok(visibleWidth(line) <= 106, `${visibleWidth(line)} > 106`);

  setLatestSelection(runtime, {
    ...snapshot,
    filePath: `/repo/${"한글".repeat(80)}.ts`,
  });
  const [lineWithRange] = widget.render(106);

  assert.ok(lineWithRange);
  assert.ok(lineWithRange.includes("..."));
  assert.ok(lineWithRange.includes("#L10-L20"));
  assert.ok(lineWithRange.indexOf("...") < lineWithRange.indexOf("#L10-L20"));
  assert.ok(visibleWidth(lineWithRange) <= 106, `${visibleWidth(lineWithRange)} > 106`);
});

void test("routes IDE status to widget or statusline based on status_display", () => {
  const runtime = createRuntime();
  runtime.connectionStatus = "connected";
  setLatestSelection(runtime, snapshot);

  let widgetFactory: unknown;
  let statusText: string | undefined = "stale";
  const ctx = {
    cwd: "/repo",
    hasUI: true,
    ui: {
      setWidget: (_id: string, factory: unknown) => {
        widgetFactory = factory;
      },
      setStatus: (_id: string, text: string | undefined) => {
        statusText = text;
      },
    },
  } as unknown as NonNullable<typeof runtime.ctx>;

  updateIdeUi(runtime, ctx, "widget");
  assert.equal(typeof widgetFactory, "function");
  assert.equal(statusText, undefined);

  widgetFactory = undefined;
  statusText = "stale";
  updateIdeUi(runtime, ctx, "statusline");
  assert.equal(widgetFactory, undefined);
  assert.equal(statusText, "⧉ ⇡ main.ts#L10-L20");
});

void test("statusline status text uses the same segment colors as the widget", () => {
  const runtime = createRuntime();
  runtime.connectionStatus = "connected";
  setLatestSelection(runtime, snapshot);

  // Inject a fake active Pi theme so statusline colorization matches production.
  const themeKey = Symbol.for("@earendil-works/pi-coding-agent:theme");
  const previousTheme = (globalThis as Record<symbol, unknown>)[themeKey];
  (globalThis as Record<symbol, unknown>)[themeKey] = {
    fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
  };

  let statusText: string | undefined;
  const ctx = {
    cwd: "/repo",
    hasUI: true,
    ui: {
      setWidget: () => {},
      setStatus: (_id: string, text: string | undefined) => {
        statusText = text;
      },
    },
  } as unknown as NonNullable<typeof runtime.ctx>;

  try {
    updateIdeUi(runtime, ctx, "statusline");
    assert.equal(statusText, "<success>⧉ ⇡ </success><success>main.ts</success><success>#L10-L20</success>");

    runtime.connectionStatus = "error";
    updateIdeUi(runtime, ctx, "statusline");
    assert.equal(statusText, "<dim>⧉ </dim><error>✕</error>");

    runtime.connectionStatus = "connecting";
    updateIdeUi(runtime, ctx, "statusline");
    assert.match(statusText ?? "", /^<dim>⧉ .+<\/dim>$/);
  } finally {
    if (previousTheme === undefined) delete (globalThis as Record<symbol, unknown>)[themeKey];
    else (globalThis as Record<symbol, unknown>)[themeKey] = previousTheme;
  }
});
