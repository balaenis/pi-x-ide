// ABOUTME: Public IDE discovery and WebSocket client shared by the Pi CLI and Pi Roam.
// ABOUTME: Keeps CLI state, the TUI, and prompt hooks outside this module.

export {
  IDE_CONNECT_TIMEOUT_MS,
  IdeConnection,
  IdeConnectionTimeoutError,
  type IdeConnectionCallbacks,
  type IdeConnectionOptions,
} from "./connection.js";
export {
  discoverIdeCandidates,
  discoverIdeCandidatesEffect,
  resolveBestIdeCandidate,
  sortCandidates,
  type DiscoverOptions,
} from "./discovery.js";
export {
  IDE_HOST_TCP_PROBE_TIMEOUT_MS,
  PI_X_IDE_HOST_OVERRIDE_ENV,
  parseDefaultGateway,
  resolveIdeHost,
  resolveIdeHostEffect,
  resolveWslDefaultGateway,
  tcpReachable,
  type ResolveIdeHostOptions,
} from "./ide-host.js";
export type {
  AtMentionedParams,
  EditorSelectionSnapshot,
  LockFileCandidate,
  SelectionClearedParams,
  SelectionChangedParams,
} from "../shared/protocol.js";
export { formatEditorContext, formatLineRange, snapshotKey } from "../shared/format.js";
export { normalizePathForComparison } from "../shared/paths.js";
