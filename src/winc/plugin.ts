// ABOUTME: Runs the Winc code-plugin process that bridges Winc editor state to Pi over the shared lock-file protocol.
// ABOUTME: Speaks Winc's stdio JSON-RPC on one side and hosts the authenticated WebSocket server on the other.
import { formatRangeMention, snapshotKey } from "../shared/format.js";
import { IdeWebSocketServer } from "../shared/ide-server.js";
import {
  createAuthToken,
  createIdeLockFile,
  createIdeLockFilePath,
  refreshIdeLockFile,
  removeIdeLockFile,
  writeIdeLockFile,
} from "../shared/lock-file.js";
import { startLockFileHeartbeat, type LockFileHeartbeatHandle } from "../shared/lock-file-heartbeat.js";
import { isPathInsideOrEqual, resolveLockDir } from "../shared/paths.js";
import type { AtMentionedParams, EditorSelectionSnapshot, IdeLockFile, SelectionRange } from "../shared/protocol.js";
import { WincFrameParser, writeFrame } from "./framing.js";
import {
  isWincRpcNotification,
  isWincRpcRequest,
  isWincRpcResponse,
  methodNotFoundResponse,
  notifyNotification,
  parseWincGetEditorResult,
  parseWincNotification,
  readWincErrorResponse,
  watchSelectionNotification,
  type WincInbound,
  type WincSelection,
  type WincWorkspaceFolder,
} from "./schema.js";
import { extractSelectionRanges, WincTextDocument } from "./text.js";

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const CLEARED_SNAPSHOT_KEY = "\u0000winc:cleared";

export interface WincPluginOptions {
  lockDir?: string;
  name?: string;
  heartbeatIntervalMs?: number;
  requestTimeoutMs?: number;
  pid?: number;
  runningInWindows?: boolean;
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
}

export interface WincPluginHandle {
  server: IdeWebSocketServer;
  lockFilePath: string;
  stop: () => Promise<void>;
}

interface TrackedDocument {
  id: number;
  revision: number;
  buffer?: WincTextDocument;
  path: string | null;
  name: string;
}

interface ActiveCaret {
  document: number;
  revision: number;
  selections: WincSelection[];
}

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface RuntimeState {
  initialized: boolean;
  stopped: boolean;
  stopPromise?: Promise<void>;
  locale: string;
  notifications: Set<string>;
  events: Set<string>;
  requests: Set<string>;
  workspace: WincWorkspaceFolder | null;
  extraFolders: WincWorkspaceFolder[];
  folders: string[];
  lockFile?: IdeLockFile;
  heartbeat?: LockFileHeartbeatHandle;
  latestSelection?: EditorSelectionSnapshot;
  lastPublishedKey: string;
  activeDocumentId: number | null | undefined;
  activeDocument?: { document: number; path: string | null } | null;
  selection: ActiveCaret | null | undefined;
  documents: Map<number, TrackedDocument>;
  pending: Map<number | string, PendingRequest>;
  nextRequestId: number;
  syncInFlight: boolean;
  syncRequested: boolean;
}

export async function startWincPlugin(options: WincPluginOptions = {}): Promise<WincPluginHandle> {
  const stdin: NodeJS.ReadableStream = options.stdin ?? process.stdin;
  const stdout: NodeJS.WritableStream = options.stdout ?? process.stdout;
  const stderr: NodeJS.WritableStream = options.stderr ?? process.stderr;
  const ownsProcessStreams = options.stdin === undefined && options.stdout === undefined;
  const lockDir = options.lockDir ?? resolveLockDir();
  const serverName = options.name ?? "Winc";
  const pid = options.pid ?? process.pid;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const authToken = createAuthToken();
  const warned = new Set<string>();

  const state: RuntimeState = {
    initialized: false,
    stopped: false,
    locale: "en-US",
    notifications: new Set(),
    events: new Set(),
    requests: new Set(),
    workspace: null,
    extraFolders: [],
    folders: [],
    lastPublishedKey: CLEARED_SNAPSHOT_KEY,
    activeDocumentId: undefined,
    selection: undefined,
    documents: new Map(),
    pending: new Map(),
    nextRequestId: 1,
    syncInFlight: false,
    syncRequested: false,
  };

  const log = (message: string): void => {
    stderr.write(`pi-x-ide winc: ${message}\n`);
  };
  const warnOnce = (key: string, message: string): void => {
    if (warned.has(key)) return;
    warned.add(key);
    log(message);
  };
  const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

  const server = new IdeWebSocketServer(authToken, { name: serverName, ide: "winc" }, () => state.latestSelection);
  const port = await server.start();
  const lockFilePath = createIdeLockFilePath("winc", port, pid, lockDir);

  const send = (message: unknown): void => {
    if (state.stopped) return;
    try {
      writeFrame(stdout, message);
    } catch (error) {
      log(`failed to write to stdout: ${errorMessage(error)}`);
    }
  };

  const logMissingWatch = (): void => {
    warnOnce(
      "watchSelection",
      "this Winc version does not announce winc/watchSelection and winc/selectionChanged; selection tracking is disabled",
    );
  };

  const sendRequest = (method: string, params: unknown): Promise<unknown> => {
    return new Promise((resolve, reject) => {
      if (state.stopped) {
        reject(new Error("Winc plugin stopped"));
        return;
      }
      const id = state.nextRequestId;
      state.nextRequestId += 1;
      const timer = setTimeout(() => {
        state.pending.delete(id);
        reject(new Error(`timed out waiting for ${method}`));
      }, requestTimeoutMs);
      timer.unref?.();
      state.pending.set(id, { resolve, reject, timer });
      try {
        writeFrame(stdout, { jsonrpc: "2.0", id, method, params });
      } catch (error) {
        clearTimeout(timer);
        state.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  };

  const bestWorkspaceFolder = (filePath: string): string | undefined => {
    let best: string | undefined;
    for (const folder of state.folders) {
      if (!isPathInsideOrEqual(folder, filePath)) continue;
      if (!best || folder.length > best.length) best = folder;
    }
    return best;
  };

  const makeSnapshot = (filePath: string, ranges: SelectionRange[]): EditorSelectionSnapshot => {
    const workspaceFolder = bestWorkspaceFolder(filePath);
    return {
      source: "winc",
      filePath,
      ...(workspaceFolder ? { workspaceFolder } : {}),
      ranges,
    };
  };

  const publishSnapshot = (snapshot: EditorSelectionSnapshot): void => {
    const key = snapshotKey(snapshot);
    state.latestSelection = snapshot;
    if (state.lastPublishedKey === key) return;
    state.lastPublishedKey = key;
    server.broadcast({
      jsonrpc: "2.0",
      method: "selection_changed",
      params: { ...snapshot, receivedAt: Date.now() },
    });
  };

  const publishCleared = (): void => {
    state.latestSelection = undefined;
    if (state.lastPublishedKey === CLEARED_SNAPSHOT_KEY) return;
    state.lastPublishedKey = CLEARED_SNAPSHOT_KEY;
    server.broadcast({
      jsonrpc: "2.0",
      method: "selection_cleared",
      params: { source: "winc", reason: "no-active-editor", receivedAt: Date.now() },
    });
  };

  const publishFileFallback = (): void => {
    const selection = state.selection;
    if (!selection || state.activeDocumentId === null) return;
    const doc = state.documents.get(selection.document);
    const path =
      doc?.path ?? (state.activeDocument?.document === selection.document ? state.activeDocument.path : null);
    if (!path) return;
    publishSnapshot(makeSnapshot(path, []));
  };

  const maybePublish = (allowResync: boolean): void => {
    const active = state.activeDocumentId;
    const selection = state.selection;
    if (active === null || selection === null) {
      publishCleared();
      return;
    }
    if (selection === undefined) return;
    if (active !== undefined && active !== selection.document) return;
    const doc = state.documents.get(selection.document);
    if (!doc) {
      if (allowResync) requestEditorSync();
      return;
    }
    if (doc.path === null) {
      publishCleared();
      return;
    }
    if (!doc.buffer || doc.revision !== selection.revision) {
      if (allowResync) requestEditorSync();
      return;
    }
    const ranges = extractSelectionRanges(doc.buffer, selection.selections);
    if (!ranges) {
      if (allowResync) requestEditorSync();
      return;
    }
    publishSnapshot(makeSnapshot(doc.path, ranges));
  };

  function requestEditorSync(): void {
    if (state.stopped) return;
    if (!state.requests.has("winc/getEditor")) {
      warnOnce(
        "getEditor",
        "this Winc version does not announce winc/getEditor; editor text resynchronization is disabled",
      );
      return;
    }
    if (state.syncInFlight) {
      state.syncRequested = true;
      return;
    }
    state.syncInFlight = true;
    void sendRequest("winc/getEditor", { text: true })
      .then((raw) => {
        if (state.stopped) return;
        if (raw === null) {
          state.selection = null;
          state.activeDocumentId = null;
          state.activeDocument = null;
          publishCleared();
          return;
        }
        const parsed = parseWincGetEditorResult(raw);
        if (!parsed) {
          log("ignored malformed winc/getEditor result");
          return;
        }
        if (parsed.path === null) {
          state.documents.set(parsed.document, {
            id: parsed.document,
            revision: parsed.revision,
            path: null,
            name: parsed.name ?? "",
          });
        } else {
          const existing = state.documents.get(parsed.document);
          const buffer =
            parsed.text !== undefined
              ? new WincTextDocument(parsed.text)
              : existing?.revision === parsed.revision
                ? existing.buffer
                : undefined;
          if (!buffer) {
            log("winc/getEditor returned a document without text");
            return;
          }
          state.documents.set(parsed.document, {
            id: parsed.document,
            revision: parsed.revision,
            buffer,
            path: parsed.path,
            name: parsed.name ?? existing?.name ?? "",
          });
        }
        const current = state.selection;
        const adopt =
          current === undefined ||
          (current !== null && current.document === parsed.document && parsed.revision >= current.revision);
        if (adopt) {
          state.selection = {
            document: parsed.document,
            revision: parsed.revision,
            selections: parsed.selections,
          };
        }
        maybePublish(true);
      })
      .catch((error: unknown) => {
        if (state.stopped) return;
        log(`winc/getEditor failed: ${errorMessage(error)}`);
        publishFileFallback();
      })
      .finally(() => {
        state.syncInFlight = false;
        if (state.syncRequested && !state.stopped) {
          state.syncRequested = false;
          maybePublish(true);
        }
      });
  }

  const notify = (message: string): void => {
    send(notifyNotification(message));
  };

  const attachMessage = (): string => {
    const locale = state.locale.toLowerCase();
    if (locale === "zh-hant" || locale.startsWith("zh-tw") || locale.startsWith("zh-hk")) {
      return "請先在工作區中開啟已儲存的檔案，再附加到 Pi。";
    }
    if (locale.startsWith("zh")) {
      return "请先在工作区中打开已保存的文件，再附加到 Pi。";
    }
    return "Open a saved file in the workspace before attaching to Pi.";
  };

  const attachSelection = async (): Promise<void> => {
    if (state.stopped) return;
    if (!state.requests.has("winc/getEditor")) {
      warnOnce("attach", "this Winc version does not announce winc/getEditor; attach is unavailable");
      return;
    }
    let raw: unknown;
    try {
      raw = await sendRequest("winc/getEditor", { text: true });
    } catch (error) {
      if (state.stopped) return;
      log(`attach failed: ${errorMessage(error)}`);
      notify(attachMessage());
      return;
    }
    if (state.stopped) return;
    if (raw === null) {
      notify(attachMessage());
      return;
    }
    const parsed = parseWincGetEditorResult(raw);
    if (!parsed) {
      log("ignored malformed winc/getEditor result during attach");
      notify(attachMessage());
      return;
    }
    if (parsed.path === null) {
      state.documents.set(parsed.document, {
        id: parsed.document,
        revision: parsed.revision,
        path: null,
        name: parsed.name ?? "",
      });
      notify(attachMessage());
      return;
    }
    if (parsed.text !== undefined) {
      state.documents.set(parsed.document, {
        id: parsed.document,
        revision: parsed.revision,
        buffer: new WincTextDocument(parsed.text),
        path: parsed.path,
        name: parsed.name ?? "",
      });
    }
    const doc = state.documents.get(parsed.document);
    if (!doc?.buffer || doc.revision !== parsed.revision) {
      notify(attachMessage());
      return;
    }
    const ranges = extractSelectionRanges(doc.buffer, parsed.selections);
    if (!ranges) {
      log("selected positions are outside the document text");
      notify(attachMessage());
      return;
    }
    const snapshot = makeSnapshot(parsed.path, ranges);
    const params: AtMentionedParams = {
      ...snapshot,
      rangeText: formatRangeMention(snapshot),
      receivedAt: Date.now(),
    };
    state.activeDocumentId = parsed.document;
    state.activeDocument = { document: parsed.document, path: parsed.path };
    state.selection = { document: parsed.document, revision: parsed.revision, selections: parsed.selections };
    state.latestSelection = snapshot;
    state.lastPublishedKey = snapshotKey(snapshot);
    server.broadcast({ jsonrpc: "2.0", method: "at_mentioned", params });
  };

  const computeFolders = (): string[] => {
    const folders: string[] = [];
    const seen = new Set<string>();
    for (const folder of [state.workspace, ...state.extraFolders]) {
      const path = folder?.path;
      if (typeof path !== "string" || path.length === 0 || seen.has(path)) continue;
      seen.add(path);
      folders.push(path);
    }
    return folders;
  };

  const writeLockForWorkspace = async (): Promise<void> => {
    if (state.stopped) return;
    if (state.folders.length === 0) {
      if (state.lockFile) {
        state.lockFile = undefined;
        await removeIdeLockFile(lockFilePath);
      }
      return;
    }
    state.lockFile = state.lockFile
      ? refreshIdeLockFile(state.lockFile, state.folders)
      : createIdeLockFile({
          ide: "winc",
          name: serverName,
          port,
          authToken,
          workspaceFolders: state.folders,
          pid,
          ...(options.runningInWindows === undefined ? {} : { runningInWindows: options.runningInWindows }),
        });
    await writeIdeLockFile(lockFilePath, state.lockFile, lockDir);
  };

  const refreshWorkspaceLock = (): void => {
    state.folders = computeFolders();
    if (!state.heartbeat) return;
    void state.heartbeat.refreshNow().catch((error: unknown) => {
      log(`failed to update the lock file: ${errorMessage(error)}`);
    });
  };

  state.heartbeat = startLockFileHeartbeat(writeLockForWorkspace, {
    intervalMs: options.heartbeatIntervalMs,
    onError: (error) => {
      log(`failed to refresh the lock file: ${errorMessage(error)}`);
    },
  });

  const handleInitialize = (params: Extract<WincInbound, { kind: "initialize" }>["params"]): void => {
    if (state.initialized) return;
    state.initialized = true;
    state.locale = params.locale;
    state.notifications = new Set(params.capabilities.notifications);
    state.events = new Set(params.capabilities.events);
    state.requests = new Set(params.capabilities.requests);
    state.workspace = params.workspace;
    state.extraFolders = params.folders;
    refreshWorkspaceLock();
    if (state.notifications.has("winc/watchSelection") && state.events.has("winc/selectionChanged")) {
      send(watchSelectionNotification(true));
    } else {
      logMissingWatch();
    }
  };

  const handleNotification = (message: WincInbound): void => {
    switch (message.kind) {
      case "ignored":
        return;
      case "initialize":
        handleInitialize(message.params);
        return;
      case "activeEditorChanged": {
        if (message.params.document === null) {
          state.activeDocumentId = null;
          state.activeDocument = null;
          state.selection = null;
          publishCleared();
          return;
        }
        state.activeDocumentId = message.params.document;
        state.activeDocument = { document: message.params.document, path: message.params.path };
        maybePublish(true);
        return;
      }
      case "selectionChanged": {
        if (message.params.document === null) {
          state.selection = null;
          publishCleared();
          return;
        }
        state.selection = {
          document: message.params.document,
          revision: message.params.revision,
          selections: message.params.selections,
        };
        maybePublish(true);
        return;
      }
      case "documentOpened": {
        const doc = message.params;
        state.documents.set(doc.document, {
          id: doc.document,
          revision: doc.revision,
          buffer: doc.path === null ? undefined : new WincTextDocument(doc.text),
          path: doc.path,
          name: doc.name ?? "",
        });
        maybePublish(false);
        return;
      }
      case "documentChanged": {
        const doc = state.documents.get(message.params.document);
        if (!doc) return;
        let buffer: WincTextDocument | undefined;
        if (doc.path !== null && message.params.text !== undefined) {
          buffer = new WincTextDocument(message.params.text);
        } else if (
          doc.path !== null &&
          message.params.changes &&
          message.params.baseRevision === doc.revision &&
          doc.buffer
        ) {
          buffer = doc.buffer.applyChanges(message.params.changes);
        }
        state.documents.set(doc.id, { ...doc, revision: message.params.revision, buffer });
        maybePublish(false);
        return;
      }
      case "documentClosed": {
        const id = message.params.document;
        state.documents.delete(id);
        if (state.activeDocumentId === id) {
          state.activeDocumentId = null;
          state.activeDocument = null;
        }
        if (state.selection && state.selection.document === id) {
          state.selection = null;
          publishCleared();
        }
        return;
      }
      case "action":
        if (message.params.action === "attach") {
          void attachSelection().catch((error: unknown) => {
            log(`attach failed: ${errorMessage(error)}`);
          });
        }
        return;
      case "workspaceChanged":
        state.workspace = message.workspace;
        refreshWorkspaceLock();
        return;
      case "foldersChanged":
        state.extraFolders = message.folders;
        refreshWorkspaceLock();
        return;
      case "exit":
        stopSafely("winc/exit");
        return;
    }
  };

  const handleRawMessage = (raw: unknown): void => {
    if (state.stopped) return;
    if (isWincRpcResponse(raw)) {
      const id = raw.id;
      const pending = state.pending.get(id);
      if (!pending) return;
      state.pending.delete(id);
      clearTimeout(pending.timer);
      const error = readWincErrorResponse(raw);
      if (error) {
        pending.reject(new Error(`Winc error ${error.code}: ${error.message}`));
      } else {
        pending.resolve(raw.result);
      }
      return;
    }
    if (isWincRpcRequest(raw)) {
      send(methodNotFoundResponse(raw.id));
      return;
    }
    if (isWincRpcNotification(raw)) {
      const parsed = parseWincNotification(raw.method, raw.params);
      if (!parsed) {
        log(`ignored malformed ${raw.method} notification`);
        return;
      }
      handleNotification(parsed);
    }
  };

  const stop = (): Promise<void> => {
    if (state.stopPromise) return state.stopPromise;
    state.stopped = true;
    state.stopPromise = (async () => {
      stdin.removeListener("data", onData);
      stdin.removeListener("end", onStdinClosed);
      stdin.removeListener("close", onStdinClosed);
      stdin.removeListener("error", onStdinError);
      stdout.removeListener("error", onStdoutError);
      if (ownsProcessStreams) {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
        process.off("beforeExit", onBeforeExit);
      }
      for (const [id, pending] of state.pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error("Winc plugin stopped"));
        state.pending.delete(id);
      }
      await state.heartbeat?.stop();
      await removeIdeLockFile(lockFilePath);
      state.lockFile = undefined;
      await server.stop();
      if (ownsProcessStreams) (stdin as { destroy?: () => void }).destroy?.();
    })();
    return state.stopPromise;
  };

  const stopSafely = (reason: string): void => {
    void stop().catch((error: unknown) => {
      log(`failed to stop after ${reason}: ${errorMessage(error)}`);
    });
  };

  const parser = new WincFrameParser(
    (message) => handleRawMessage(message),
    (error) => log(error.message),
  );
  const onData = (chunk: Buffer | string): void => {
    parser.push(chunk);
  };
  const onStdinClosed = (): void => stopSafely("stdin close");
  const onStdinError = (error: Error): void => {
    log(`stdin error: ${errorMessage(error)}`);
    stopSafely("stdin error");
  };
  const onStdoutError = (error: Error): void => {
    log(`stdout error: ${errorMessage(error)}`);
    stopSafely("stdout error");
  };
  const onSignal = (): void => stopSafely("process signal");
  const onBeforeExit = (): void => stopSafely("beforeExit");

  stdin.on("data", onData);
  stdin.on("end", onStdinClosed);
  stdin.on("close", onStdinClosed);
  stdin.on("error", onStdinError);
  stdout.on("error", onStdoutError);
  if (ownsProcessStreams) {
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    process.once("beforeExit", onBeforeExit);
  }

  return { server, lockFilePath, stop };
}
