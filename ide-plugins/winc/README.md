# Pi × IDE for Winc

Winc code plugin that shares the active file and selection with Pi.

The plugin process (`pi-x-ide-winc`) is a standalone executable compiled from
`src/winc/main.ts`. It speaks Winc's JSON-RPC protocol over stdin/stdout and hosts
the authenticated local WebSocket server that Pi connects to. It uses the same
lock file (`winc-<pid>-<port>.lock`) and protocol as the other IDE integrations,
so `pi-x-ide` needs no Winc-specific connection code.

## Requirements

- Winc 0.4.0 or newer (`winc/watchSelection` and `winc/getEditor`).
- No Node.js runtime is required by the plugin.

## Build

`package:winc-plugin` compiles the standalone binary with Bun and writes an
installable plugin ZIP:

```bash
mise run package:winc-plugin       # current platform
mise run package:winc-plugin:all   # macOS, Linux, Windows (x64 and arm64)
```

Outputs:

- `ide-plugins/winc/.winc-bin/pi-x-ide-winc` (`.exe` on Windows): host binary
  for loading `ide-plugins/winc` as a development plugin or copying the folder.
- `dist/winc-plugin/pi-x-ide-winc-<platform>-<arch>.zip`: self-contained plugin
  package containing the manifest, locales, README, and `.winc-bin` executable
  for that platform and architecture.

## Install

1. Build the ZIP for the platform and architecture that runs Winc.
2. In Winc, open **Settings → Plugins → Add Plugin → Choose ZIP archive** and
   select the ZIP.
3. Enable **Pi × IDE** and approve its permissions: start the bundled executable
   and read files in the workspace.

For plugin development, run `mise run package:winc-plugin` and load
`ide-plugins/winc` with **Load Development Plugin**.

See `docs/how-to/install-winc.md` for the full guide, including how to attach a
selection and known limitations.
