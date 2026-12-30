# Install the Winc plugin

Winc support uses a Winc **code plugin**. The plugin process reads editor events
from Winc over stdin/stdout and hosts the local WebSocket server that Pi
connects to. It writes the same lock file as the other integrations, so Pi needs
no Winc-specific setup.

## Prerequisites

- The [`pi`](https://github.com/earendil-works/pi-coding-agent) CLI installed.
- The `pi-x-ide` Pi package installed: `pi install npm:pi-x-ide`.
- Winc 0.4.0 or newer.
- Node.js 20 or newer on `PATH`.

## Install the plugin

The plugin lives in `ide-plugins/winc` in this repository. Copy that whole
folder to Winc's plugin directory, or install it in place:

1. Start Winc. If **Settings → Plugins** is missing, enable **Plugins** under
   **Settings → Modules**.
2. Open **Settings → Plugins** and choose **Add Plugin**.
3. Select the `ide-plugins/winc` folder. For plugin development, **Load
   Development Plugin** loads the same folder in place.
4. Enable **Pi × IDE** and approve its permissions: start `node`, and read files
   in the current workspace.

Winc does not start the plugin process when you enable it. The process starts
when a text document opens in the window.

If you copy the folder instead, the default plugin directory is:

- **Windows:** `%APPDATA%\winc\plugins`
- **macOS:** `~/Library/Application Support/winc/plugins`
- **Linux:** `$XDG_CONFIG_HOME/winc/plugins`, or `~/.config/winc/plugins`

## Verify the connection

1. Open a local project folder in Winc.
2. Open a file and select some text.
3. Start Pi in a terminal opened in the same project directory:

   ```bash
   pi
   ```

4. The Pi widget should show the file and range:

   ```
   ⧉ ⇡ foo.ts#L10-L20
   ```

If the widget does not appear, see
[Troubleshoot a missing connection](troubleshoot-connection.md). Winc reports
plugin startup errors in the plugin's output log: open the command palette and
run **Pi × IDE: Show Output**.

## Attach a selection

With text selected in Winc, either:

- Press `Ctrl+Alt+K` in the Winc editor (macOS: `Cmd+Option+K`), or
- Right-click in the editor and choose **Attach Selection to Pi**, or
- Focus the Pi TUI and press `Ctrl+Alt+K`.

Pi inserts `@relative/path#Lx-Ly` into the input box and caches the selected text
for the next message. You can also attach with no selection: Pi then inserts
`@relative/path` and sends file-level context only.

If no saved workspace file is active, the plugin shows a Winc notification that
asks you to open one first.

## How tracking works

The plugin manifest declares `main.documents: ["*"]`, so Winc starts the plugin
process when a text document is open and sends document snapshots and
incremental changes. The process also sends `winc/watchSelection` and receives
`winc/selectionChanged` events for cursor and selection updates.

Winc positions are 1-based lines and Unicode-scalar columns. The plugin converts
them to Pi's 0-based lines and UTF-16 character offsets, builds selection text
from the tracked document, and broadcasts `selection_changed`,
`selection_cleared`, or `at_mentioned` to Pi over its local WebSocket. When the
cached document version does not match a selection event, or when you trigger
attach, the plugin requests a fresh snapshot with `winc/getEditor`.

The plugin writes `~/.pi/pi-x-ide/lock/winc-<pid>-<port>.lock` while a local
workspace folder is open. It removes the lock on `winc/exit` or stdin close, and
refreshes it every 15 minutes.

## Limitations

- **Local workspaces only.** SSH and other remote workspaces have no local
  `path`; the plugin does not advertise a lock file for them. Remote `path:
  null` entries, including attached remote folders, are ignored.
- **Workspace scope.** Winc gives the plugin access only to files inside the
  opened workspace folder. Active files outside it do not produce a selection
  snapshot.
- **Large documents.** Winc exposes editor text up to 16 MiB to plugins. For a
  larger file, selection text is unavailable; Pi can still show the active file
  with an empty range when the active path is known.
- **No Diagnostic Quick Fix.** Winc does not expose language-server diagnostics
  to code plugins through this integration.
- **No auto-install.** Winc has no equivalent of `code --install-extension`.
  Install or load the plugin folder manually.
- **Node.js runtime.** The plugin runs as `node ${plugin:dir}/main.cjs` and
  needs Node.js 20 or newer on `PATH`.
