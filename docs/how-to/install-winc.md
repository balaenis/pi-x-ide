# Install the Winc plugin

Winc support uses a Winc **code plugin**. The plugin process is a standalone
executable that reads editor events from Winc over stdin/stdout and hosts the
local WebSocket server that Pi connects to. It writes the same lock file as the
other integrations, so Pi needs no Winc-specific setup.

## Prerequisites

- The [`pi`](https://github.com/earendil-works/pi-coding-agent) CLI installed.
- The `pi-x-ide` Pi package installed: `pi install npm:pi-x-ide`.
- Winc 0.4.0 or newer.
- A Winc plugin package: install directly from the Git address
  `https://github.com/balaenis/pi-x-ide.git`, or use a platform ZIP built as
  described below.

Node.js is not required on the machine that runs Winc. Node.js, Bun, and mise
are needed only to build the ZIP from this repository.

## Install from a Git address

Winc can clone the repository, find `plugins/winc`, and download the matching
standalone executable for the current OS and architecture.

1. In Winc, open **Settings → Plugins → Add Plugin → Install from Git address**.
2. Enter:

   ```text
   https://github.com/balaenis/pi-x-ide.git
   ```

3. Winc clones the default branch and verifies the downloaded binary archive
   against the SHA-256 digest in `plugins/winc/plugin.json`.
4. Enable **Pi × IDE** and approve its permissions.

Git installation downloads binaries from the `winc-binaries` release. The
release workflow creates that release and its assets. Until it exists, Winc's
**Add Plugin** installation (Git, directory, or ZIP) cannot download the binary.
For local development before a release, build the plugin and load
`plugins/winc` with **Load Development Plugin**, or copy that folder with its
`.winc-bin` directory into Winc's plugin directory.

The plugin has no Node.js runtime dependency. Node.js, Bun, and mise are
needed only to build the ZIP from this repository.

## Build the plugin ZIP

From this repository, run:

```bash
mise run package:winc-plugin
```

The command compiles `src/winc/main.ts` into a standalone executable, writes
content-addressed binary archives for `main.binaries` under
`dist/winc-binaries/`, and writes a self-contained plugin ZIP:

```
dist/winc-plugin/pi-x-ide-winc-<platform>-<arch>.zip
```

It also places the current host's executable in
`plugins/winc/.winc-bin/pi-x-ide-winc` (`.exe` on Windows). To build every
supported target, run `mise run package:winc-plugin:all`. Supported targets are
`macos-arm64`, `macos-x64`, `linux-arm64`, `linux-x64`, `windows-arm64`, and
`windows-x64`. The all-target build also updates the archive URLs, SHA-256
digests, and sizes in `plugins/winc/plugin.json` `main.binaries`; commit that
manifest together with code changes that alter the binaries.

## Install from a ZIP archive

1. Start Winc. If **Settings → Plugins** is missing, enable **Plugins** under
   **Settings → Modules**.
2. Open **Settings → Plugins** and choose **Add Plugin → Choose ZIP archive**
   (选择 ZIP 压缩包).
3. Select the plugin ZIP for this machine, for example
   `pi-x-ide-winc-windows-x64.zip`. Because the manifest declares
   `main.binaries`, Winc downloads the matching binary archive from the
   `winc-binaries` release during installation.
4. Enable **Pi × IDE** and approve its permissions: start the bundled executable
   and read files in the current workspace.

For plugin development, **Load Development Plugin** can load
`plugins/winc` in place after `mise run package:winc-plugin` has populated
its `.winc-bin` directory.

Winc does not start the plugin process when you enable it. The process starts
when a text document opens in the window.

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

- **Platform-specific packages.** Each plugin ZIP and binary archive contains
  one native executable for one OS and architecture. Git installation picks the
  matching archive automatically; with a ZIP, choose the one that matches the
  machine running Winc. Update by installing a new ZIP or reinstalling from Git.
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
  Install or load the plugin ZIP or folder manually.
