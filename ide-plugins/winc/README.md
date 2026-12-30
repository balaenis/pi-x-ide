# Pi × IDE for Winc

Winc code plugin that shares the active file and selection with Pi.

The plugin process (`main.cjs`) speaks Winc's JSON-RPC protocol over stdin/stdout
and hosts the authenticated local WebSocket server that Pi connects to. It uses
the same lock file (`winc-<pid>-<port>.lock`) and protocol as the other IDE
integrations, so `pi-x-ide` needs no Winc-specific connection code.

## Requirements

- Winc 0.4.0 or newer (`winc/watchSelection` and `winc/getEditor`).
- Node.js 20 or newer on `PATH`.

## Install

1. Copy this directory to Winc's plugin directory, or use **Settings → Plugins →
   Add Plugin** and select the `ide-plugins/winc` folder.
2. Enable **Pi × IDE** and approve the `node` process permission and the
   workspace file permission.
3. Open a local project folder in Winc, then start `pi` inside the same folder.

See `docs/how-to/install-winc.md` for the full guide, including how to attach a
selection and known limitations.

## Development

`main.cjs` is generated from `src/winc/main.ts`:

```bash
mise run package:winc-plugin
```

`winc plugin check ide-plugins/winc` validates `plugin.json`.
