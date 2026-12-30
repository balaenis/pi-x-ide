# Architecture

Pi × IDE bridges two processes that normally know nothing about each other: your
IDE and the Pi TUI. This page explains the moving parts, the data flow, and why
each editor connects differently. It is understanding-oriented — for exact
message shapes and field semantics, see the
[protocol specification](../specs/ide-protocol.md).

## The three roles

| Role             | Who                                                                                        | Responsibility                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| **IDE plugin**   | VS Code extension, JetBrains plugin, Neovim Lua plugin + sidecar, Winc code plugin process | Observe the active editor and selection, expose them over a local WebSocket.     |
| **Lock file**    | Written by the IDE plugin, read by Pi                                                      | Advertise the WebSocket endpoint (host, port, auth token) and workspace folders. |
| **Pi extension** | `pi-x-ide` loaded into the Pi TUI                                                          | Discover lock files, connect, receive selections, inject them as LLM context.    |

Zed is the exception: it has no plugin, so Pi reads Zed's local state database
directly. See [Why each editor connects differently](#why-each-editor-connects-differently).

## Data flow

```
User selects text in the IDE
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ IDE plugin (VS Code / JetBrains / Neovim / Winc)         │
│                                                          │
│  Captures editor + selection, broadcasts a               │
│  JSON-RPC "selection_changed" notification.              │
└──────────────────────┬───────────────────────────────────┘
                       │  WebSocket  ws://127.0.0.1:<port>
                       │  Auth: x-pi-x-ide-authorization header
                       ▼
┌──────────────────────────────────────────────────────────┐
│ Pi extension  (src/core/connection.ts)                   │
│                                                          │
│  Receives the notification, caches it as                 │
│  runtime.latestSelection, marks attachState = "pending", │
│  updates the TUI widget (⇡ marker).                      │
└──────────────────────┬───────────────────────────────────┘
                       │  on next user message
                       ▼
┌──────────────────────────────────────────────────────────┐
│ Pi prompt lifecycle  (packages/pi/src/context.ts)       │
│                                                          │
│  before_agent_start: snapshots the pending selection.    │
│  context_with_system: save attachments by message ID.    │
│  Merge them into request copies on the active branch.    │
│  Keep system and tool updates in their original order.   │
└──────────────────────────────────────────────────────────┘
```

The attach shortcut (`Ctrl+Alt+K` in the TUI, or the IDE's attach command) sends
an `at_mentioned` notification instead. That inserts the `@file#Lx-Ly` mention
into the Pi input box and caches the selection text so it is ready for the next
turn.

The same client modules live in `src/core/`. The Pi CLI imports them. Pi Roam
loads a bundle of those modules from `packages/pi-roam/dist/`. That package
is private. It is not part of the `pi-x-ide` npm release.

## Why each editor connects differently

Each IDE's extension API dictates the transport.

| Editor        | Mechanism                                       | Reason                                                                                                                                                                           |
| ------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **VS Code**   | WebSocket server inside the extension host      | Rich extension API: `onDidChangeTextEditorSelection`, file-system access, terminal creation. A lightweight server runs in-process — no separate process needed.                  |
| **JetBrains** | WebSocket server inside the IDE process         | Same rationale: the `com.intellij` API provides editor listeners and project-service lifecycle. The Kotlin plugin runs the server in-process.                                    |
| **Neovim**    | Separate **sidecar** process                    | Lua cannot run a WebSocket server natively. The sidecar is a standalone process that talks to Neovim over stdin/stdout (JSON lines) and exposes the WebSocket to Pi.             |
| **Zed**       | **Pi-side SQLite polling**                      | Zed has no extension API. It stores editor state in a local SQLite database, which Pi reads directly every second. The polling runs on the Pi side, not in Zed.                  |
| **Winc**      | WebSocket server in the **code plugin process** | Winc runs plugin code only as a child process over stdin/stdout JSON-RPC, never inside the Winc process. The plugin process hosts the WebSocket server and writes the lock file. |

### The Neovim sidecar

Because Neovim cannot host a WebSocket server, the Lua plugin spawns a sidecar
process (`src/nvim/sidecar.ts`) that owns the server and the lock file. The
plugin captures selections via Neovim autocmds (`CursorMoved`, `BufEnter`,
visual-mode marks), debounces them, and writes JSON messages to the sidecar's
stdin. The sidecar broadcasts them as JSON-RPC notifications to Pi.

The sidecar is resolved in this order (`ide-plugins/nvim/lua/pi_x_ide/download.lua`):

1. A platform binary bundled in `ide-plugins/nvim/bin/`.
2. A cached binary downloaded from GitHub Releases, verified by SHA256.
3. A fallback Node.js script (`pi-x-ide-nvim-sidecar.cjs`).

This is why the Neovim plugin "just works" on first start: it downloads the right
binary for your platform and falls back to Node if the download is unavailable.

### Zed polling

Pi reads Zed's state database directly (`packages/pi/src/zed.ts`). On each poll (default
1000 ms, clampable to 100–2000 ms via `PI_X_IDE_ZED_POLL_INTERVAL_MS`):

1. Check the SQLite WAL file's mtime — skip the expensive read if nothing changed
   (this matters especially under WSL, where a full snapshot would otherwise be
   copied each tick).
2. Query the active editor by joining Zed's `items`, `panes`, `workspaces`, and
   `editors` tables.
3. Score candidates by workspace match and pick the best.
4. Convert UTF-8 byte offsets to VS Code/LSP-style line/character positions.

### Winc code plugin

Winc never runs plugin code in the editor process. A code plugin is a child
process that exchanges JSON-RPC messages with Winc over stdin/stdout using
LSP-style `Content-Length` framing. The Winc plugin in `ide-plugins/winc/`
(bundled from `src/winc/`) is that child process: it receives document and
selection events from Winc and hosts the same authenticated WebSocket server as
the other integrations.

The plugin sends `winc/watchSelection` and converts Winc's 1-based
Unicode-scalar line and column positions into Pi's 0-based lines and UTF-16
character offsets. When its cached document revision does not match a selection
event, or when the user runs the attach action, it requests a fresh snapshot
with `winc/getEditor`.

## Startup and the TUI event loop

Pi awaits every `session_start` handler before its own init completes, and the
TUI cannot repaint or accept input while the single-threaded event loop is busy.
Two rules keep the extension from making Pi feel frozen — both matter most on
WSL, where `/mnt/c` is a 9P mount and every call is a round trip:

1. **`session_start` never awaits discovery or connect.** `packages/pi/src/index.ts`
   starts `startSession` as a background task (`runtime.startupTask`) and returns
   immediately; `session_shutdown` still awaits that task. The status widget
   shows a spinner first, so the wait is visible instead of silent.
2. **No synchronous filesystem calls on cross-OS mounts.** Lock directories,
   Windows user profiles (`/mnt/c/Users`), the Zed database, and config files are
   read with `fs/promises`. A synchronous `readdir`, `realpath`, or `copyFile`
   there blocks input and rendering for the whole 9P round trip. Config reads are
   cached and validated by `stat`, so the hot paths (WSL detection, discovery,
   widget updates) do not re-read the file on every call.

Discovery is still sequential per lock file, and each Windows-side lock on WSL
costs a TCP probe (500 ms timeout). Many stale locks therefore add up: clean
`/mnt/c/Users/<you>/.pi/pi-x-ide/lock/` if startup feels slow.

## Authentication model

Each IDE process generates a fresh token per session using
`randomBytes(32).toString("hex")` — a 64-character hex string
(`src/shared/lock-file.ts`). JetBrains generates the equivalent with
`SecureRandom`. The token is written to the lock file (mode `0600`) and sent only
during the WebSocket upgrade handshake, in the `x-pi-x-ide-authorization` header.
The server's `verifyClient` callback rejects any connection whose header does not
match (`src/shared/ide-server.ts`).

Tokens never leave localhost except across the WSL boundary, where the WebSocket
still targets the resolved Windows host.

## Related

- [How discovery works](discovery.md) — how Pi finds lock files and picks a
  connection.
- [Effect adoption](effect.md) — how Pi-side TypeScript may use Effect internally
  for errors, schema validation, and IO boundaries.
- [Protocol specification](../specs/ide-protocol.md) — exact message shapes,
  handshake, and notifications.
- [Feature parity](../reference/feature-parity.md) — which capabilities each
  editor supports.
