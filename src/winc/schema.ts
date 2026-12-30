// ABOUTME: Validates Winc code-plugin JSON-RPC notifications and results used by the Pi x IDE bridge.
// ABOUTME: Keeps external protocol payloads narrow so malformed Winc messages cannot crash the plugin.
import type { JsonRpcNotification, JsonRpcRequest, JsonRpcResponse } from "../shared/protocol.js";

export interface WincWorkspaceFolder {
  path: string | null;
}

export interface WincCapabilities {
  notifications: string[];
  events: string[];
  requests: string[];
}

export interface WincInitializeParams {
  protocol?: number;
  version?: string;
  locale: string;
  workspace: WincWorkspaceFolder | null;
  folders: WincWorkspaceFolder[];
  capabilities: WincCapabilities;
}

export interface WincSelection {
  start: { line: number; column: number };
  end: { line: number; column: number };
  reversed?: boolean;
}

export interface WincTextChange {
  start: { line: number; column: number };
  end: { line: number; column: number };
  text: string;
}

export interface WincActiveEditorParams {
  document: number | null;
  path: string | null;
}

export type WincSelectionChangedParams =
  | { document: null }
  | {
      document: number;
      revision: number;
      selections: WincSelection[];
    };

export interface WincDocumentOpenedParams {
  document: number;
  revision: number;
  name?: string;
  path: string | null;
  remote: unknown;
  text: string;
}

export interface WincDocumentChangedParams {
  document: number;
  revision: number;
  modified?: boolean;
  refresh?: boolean;
  text?: string;
  baseRevision?: number;
  changes?: WincTextChange[];
}

export interface WincDocumentClosedParams {
  document: number;
}

export interface WincActionParams {
  action: string;
  context?: Record<string, unknown>;
}

export interface WincGetEditorResult {
  document: number;
  revision: number;
  name?: string;
  path: string | null;
  remote: unknown;
  selections: WincSelection[];
  text?: string;
}

export type WincInbound =
  | { kind: "initialize"; params: WincInitializeParams }
  | { kind: "activeEditorChanged"; params: WincActiveEditorParams }
  | { kind: "selectionChanged"; params: WincSelectionChangedParams }
  | { kind: "documentOpened"; params: WincDocumentOpenedParams }
  | { kind: "documentChanged"; params: WincDocumentChangedParams }
  | { kind: "documentClosed"; params: WincDocumentClosedParams }
  | { kind: "action"; params: WincActionParams }
  | { kind: "workspaceChanged"; workspace: WincWorkspaceFolder | null }
  | { kind: "foldersChanged"; folders: WincWorkspaceFolder[] }
  | { kind: "exit" }
  | { kind: "ignored"; method: string };

export interface WincErrorResponse {
  code: number;
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function readPosition(value: unknown): { line: number; column: number } | undefined {
  if (!isRecord(value)) return undefined;
  const { line, column } = value;
  if (!isInteger(line) || !isInteger(column) || line < 1 || column < 1) return undefined;
  return { line, column };
}

function readSelection(value: unknown): WincSelection | undefined {
  if (!isRecord(value)) return undefined;
  const start = readPosition(value.start);
  const end = readPosition(value.end);
  if (!start || !end) return undefined;
  const reversed = typeof value.reversed === "boolean" ? value.reversed : undefined;
  return { start, end, ...(reversed === undefined ? {} : { reversed }) };
}

function readSelections(value: unknown): WincSelection[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const selections: WincSelection[] = [];
  for (const item of value) {
    const selection = readSelection(item);
    if (!selection) return undefined;
    selections.push(selection);
  }
  return selections;
}

function readWorkspaceFolder(value: unknown): WincWorkspaceFolder | undefined {
  if (!isRecord(value)) return undefined;
  const path = value.path;
  if (path !== null && path !== undefined && typeof path !== "string") return undefined;
  return { path: typeof path === "string" && path.length > 0 ? path : null };
}

function readFolderList(value: unknown): WincWorkspaceFolder[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const folders: WincWorkspaceFolder[] = [];
  for (const item of value) {
    const folder = readWorkspaceFolder(item);
    if (!folder) return undefined;
    folders.push(folder);
  }
  return folders;
}

function readInitialize(params: unknown): WincInitializeParams | undefined {
  if (!isRecord(params)) return undefined;
  let workspace: WincWorkspaceFolder | null = null;
  if (params.workspace !== null && params.workspace !== undefined) {
    const parsedWorkspace = readWorkspaceFolder(params.workspace);
    if (!parsedWorkspace) return undefined;
    workspace = parsedWorkspace;
  }
  const folders = params.folders === undefined || params.folders === null ? [] : readFolderList(params.folders);
  if (!folders) return undefined;
  const capabilities = isRecord(params.capabilities) ? params.capabilities : {};
  return {
    protocol: isInteger(params.protocol) ? params.protocol : undefined,
    version: typeof params.version === "string" ? params.version : undefined,
    locale: typeof params.locale === "string" && params.locale.length > 0 ? params.locale : "en-US",
    workspace,
    folders,
    capabilities: {
      notifications: readStringArray(capabilities.notifications),
      events: readStringArray(capabilities.events),
      requests: readStringArray(capabilities.requests),
    },
  };
}

function readActiveEditor(params: unknown): WincActiveEditorParams | undefined {
  if (!isRecord(params)) return undefined;
  if (params.document === null) return { document: null, path: null };
  if (!isInteger(params.document) || params.document < 0) return undefined;
  const path = typeof params.path === "string" && params.path.length > 0 ? params.path : null;
  return { document: params.document, path };
}

function readSelectionChanged(params: unknown): WincSelectionChangedParams | undefined {
  if (!isRecord(params)) return undefined;
  if (params.document === null) return { document: null };
  if (!isInteger(params.document) || params.document < 0) return undefined;
  if (!isInteger(params.revision) || params.revision < 0) return undefined;
  const selections = readSelections(params.selections);
  if (!selections) return undefined;
  return { document: params.document, revision: params.revision, selections };
}

function readDocumentOpened(params: unknown): WincDocumentOpenedParams | undefined {
  if (!isRecord(params)) return undefined;
  if (!isInteger(params.document) || params.document < 0) return undefined;
  if (!isInteger(params.revision) || params.revision < 0) return undefined;
  if (typeof params.text !== "string") return undefined;
  const path = params.path;
  if (path !== null && path !== undefined && typeof path !== "string") return undefined;
  return {
    document: params.document,
    revision: params.revision,
    name: typeof params.name === "string" ? params.name : undefined,
    path: typeof path === "string" && path.length > 0 ? path : null,
    remote: params.remote ?? null,
    text: params.text,
  };
}

function readChanges(value: unknown): WincTextChange[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const changes: WincTextChange[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.text !== "string") return undefined;
    const start = readPosition(item.start);
    const end = readPosition(item.end);
    if (!start || !end) return undefined;
    changes.push({ start, end, text: item.text });
  }
  return changes;
}

function readDocumentChanged(params: unknown): WincDocumentChangedParams | undefined {
  if (!isRecord(params)) return undefined;
  if (!isInteger(params.document) || params.document < 0) return undefined;
  if (!isInteger(params.revision) || params.revision < 0) return undefined;
  const common = {
    document: params.document,
    revision: params.revision,
    modified: typeof params.modified === "boolean" ? params.modified : undefined,
    refresh: params.refresh === true,
  };
  if (typeof params.text === "string") return { ...common, text: params.text };
  const changes = readChanges(params.changes);
  if (!changes || !isInteger(params.baseRevision) || params.baseRevision < 0) return undefined;
  return { ...common, changes, baseRevision: params.baseRevision };
}

function readDocumentClosed(params: unknown): WincDocumentClosedParams | undefined {
  if (!isRecord(params) || !isInteger(params.document) || params.document < 0) return undefined;
  return { document: params.document };
}

function readAction(params: unknown): WincActionParams | undefined {
  if (!isRecord(params) || typeof params.action !== "string") return undefined;
  const context = isRecord(params.context) ? params.context : undefined;
  return { action: params.action, context };
}

export function parseWincNotification(method: string, params: unknown): WincInbound | undefined {
  switch (method) {
    case "winc/initialize": {
      const parsed = readInitialize(params);
      return parsed ? { kind: "initialize", params: parsed } : undefined;
    }
    case "winc/activeEditorChanged": {
      const parsed = readActiveEditor(params);
      return parsed ? { kind: "activeEditorChanged", params: parsed } : undefined;
    }
    case "winc/selectionChanged": {
      const parsed = readSelectionChanged(params);
      return parsed ? { kind: "selectionChanged", params: parsed } : undefined;
    }
    case "winc/documentOpened": {
      const parsed = readDocumentOpened(params);
      return parsed ? { kind: "documentOpened", params: parsed } : undefined;
    }
    case "winc/documentChanged": {
      const parsed = readDocumentChanged(params);
      return parsed ? { kind: "documentChanged", params: parsed } : undefined;
    }
    case "winc/documentClosed": {
      const parsed = readDocumentClosed(params);
      return parsed ? { kind: "documentClosed", params: parsed } : undefined;
    }
    case "winc/action": {
      const parsed = readAction(params);
      return parsed ? { kind: "action", params: parsed } : undefined;
    }
    case "winc/workspaceChanged": {
      if (params === null) return { kind: "workspaceChanged", workspace: null };
      const workspace = readWorkspaceFolder(params);
      return workspace ? { kind: "workspaceChanged", workspace } : undefined;
    }
    case "winc/foldersChanged": {
      if (!isRecord(params)) return undefined;
      const folders = readFolderList(params.folders);
      return folders ? { kind: "foldersChanged", folders } : undefined;
    }
    case "winc/exit":
      return { kind: "exit" };
    default:
      return { kind: "ignored", method };
  }
}

export function parseWincGetEditorResult(value: unknown): WincGetEditorResult | undefined {
  if (!isRecord(value)) return undefined;
  if (!isInteger(value.document) || value.document < 0) return undefined;
  if (!isInteger(value.revision) || value.revision < 0) return undefined;
  if (value.path !== null && value.path !== undefined && typeof value.path !== "string") return undefined;
  if (value.text !== undefined && typeof value.text !== "string") return undefined;
  const selections = readSelections(value.selections);
  if (!selections) return undefined;
  return {
    document: value.document,
    revision: value.revision,
    name: typeof value.name === "string" ? value.name : undefined,
    path: typeof value.path === "string" && value.path.length > 0 ? value.path : null,
    remote: value.remote ?? null,
    selections,
    text: value.text,
  };
}

export function readWincErrorResponse(value: unknown): WincErrorResponse | undefined {
  if (!isRecord(value) || !isRecord(value.error)) return undefined;
  const { code, message } = value.error;
  if (!Number.isInteger(code) || typeof message !== "string") return undefined;
  return { code: code as number, message };
}

export function isWincRpcResponse(value: unknown): value is JsonRpcResponse {
  return isRecord(value) && (typeof value.id === "number" || typeof value.id === "string") && !("method" in value);
}

export function isWincRpcRequest(value: unknown): value is JsonRpcRequest {
  return (
    isRecord(value) &&
    typeof value.method === "string" &&
    (typeof value.id === "number" || typeof value.id === "string")
  );
}

export function isWincRpcNotification(value: unknown): value is JsonRpcNotification {
  return isRecord(value) && typeof value.method === "string" && (value.id === undefined || value.id === null);
}

export function watchSelectionNotification(enabled: boolean): JsonRpcNotification<{ enabled: boolean }> {
  return { jsonrpc: "2.0", method: "winc/watchSelection", params: { enabled } };
}

export function getEditorRequest(id: number, text: boolean): JsonRpcRequest<{ text: boolean }> {
  return { jsonrpc: "2.0", id, method: "winc/getEditor", params: { text } };
}

export function notifyNotification(message: string): JsonRpcNotification<{ message: string }> {
  return { jsonrpc: "2.0", method: "winc/notify", params: { message } };
}

export function methodNotFoundResponse(id: number | string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
}
