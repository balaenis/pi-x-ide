# Pi × IDE for Winc

Winc code plugin that shares the active file and selection with Pi.

The plugin process (`pi-x-ide-winc`) is a standalone executable compiled from
`src/winc/main.ts`. It speaks Winc's JSON-RPC protocol over stdin/stdout and hosts
the authenticated local WebSocket server that Pi connects to. It uses the same
lock file (`winc-<pid>-<port>.lock`) and protocol as the other IDE integrations,
so `pi-x-ide` needs no Winc-specific connection code.

`plugin.json` declares all six platform executables under `main.binaries`.
Winc downloads the matching archive when installing from a Git address, a
directory, or a ZIP archive.

## Requirements

- Winc 0.4.0 or newer (`winc/watchSelection` and `winc/getEditor`).
- No Node.js runtime is required by the plugin.

## Build

`package:winc-plugin` compiles the standalone binary with Bun and writes the
binary archives plus an installable plugin ZIP:

```bash
mise run package:winc-plugin       # current platform
mise run package:winc-plugin:all   # macOS, Linux, Windows (x64 and arm64)
```

Outputs:

- `plugins/winc/.winc-bin/pi-x-ide-winc` (`.exe` on Windows): host binary
  for loading `plugins/winc` as a development plugin or copying the folder.
- `dist/winc-plugin/pi-x-ide-winc-<platform>-<arch>.zip`: self-contained plugin
  package containing the manifest, locales, README, and `.winc-bin` executable
  for that platform and architecture.
- `dist/winc-binaries/pi-x-ide-winc-<platform>-<arch>-<hash>.zip`: binary
  archive for `main.binaries`. Winc extracts it into `.winc-bin`.

`mise run package:winc-plugin:all` also writes the archive URLs, SHA-256
digests, and sizes into `plugins/winc/plugin.json` `main.binaries`. The release
workflow verifies that the committed manifest matches a fresh build, uploads
the plugin ZIPs to the versioned release, and uploads the content-addressed
binary archives to the `winc-binaries` release.

## Install

From a Git address, enter `https://github.com/balaenis/pi-x-ide.git` in
**Settings → Plugins → Add Plugin → Install from Git address**. Winc finds
`plugins/winc` and downloads the matching archive from the `winc-binaries`
release.

From a local ZIP, build the ZIP for the platform and architecture that runs
Winc, then use **Settings → Plugins → Add Plugin → Choose ZIP archive**.

Enable **Pi × IDE** and approve its permissions: start the bundled executable
and read files in the workspace.

For plugin development, run `mise run package:winc-plugin` and load `plugins/winc`
with **Load Development Plugin**.

See `docs/how-to/install-winc.md` for the full guide, including how to attach a
selection and known limitations.
