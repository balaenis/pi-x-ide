# Install the Pi Roam adapter

The Pi Roam adapter is the private package `packages/pi-roam`. It is not part of
the `pi-x-ide` npm release. Do not publish it. Do not install it into a running
Pi unless you have a separate approval.

## Build

From the repository root:

```sh
node scripts/build-roam-client.mjs
```

This writes `packages/pi-roam/generated/`. That folder is local build output.
The plugin loads the IDE client from that folder. It does not load the CLI
source tree.

`mise run build` runs the same script after the CLI compile.

## What you can do today

The composer footer shows a TextSelect icon next to the context stats.
It does not open a socket when the plugin loads, and it does not send a chat
message.

Click the status to open the list of local IDEs for the current conversation.
The server checks that you are let in, that the conversation is on this device,
and that you may use this device. It returns the IDE name and the workspace
path. It does not return the token, host, or port. Click a row to connect. Click the connected
row to disconnect. The icon is dim when disconnected and gray when connected.
A selection highlights the icon. Only multi-line selections show a count.
Hover shows the file and the line range. The status does not show or insert the
selection text.

Auto-attach is not available. A person who is not let in, or who may not use
this device, gets no IDE list and no selection.

## Privacy

The adapter must not write the IDE token or the selection text to logs or to
saved plugin state. A selection is text you selected. It is not an instruction
to the agent.

## Removal

Delete the plugin from the Pi plugin list when that action is approved. Removing
the package from this repository does not change the published `pi-x-ide`
package.

## Limits

- The preview does not attach the selection to a sent message. There is no
  host event that tells the plugin the message was accepted.
- A remote IDE host is out of scope.
- The CLI `/ide` command, the TUI shortcut, Zed, and diagnostics stay on the
  CLI path.
