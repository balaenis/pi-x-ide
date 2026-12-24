# Install the Pi Roam adapter

The Pi Roam adapter is the private package `packages/pi-roam`. It is not part of
the `pi-x-ide` npm release. Do not publish it. Do not install it into a running
Pi unless you have a separate approval.

## Build

From the repository root:

```sh
node scripts/build-roam-client.mjs
```

This writes `packages/pi-roam/dist/`. That folder is local build output.
The plugin loads the IDE client from that folder. It does not load the CLI
source tree.

`mise run build` runs the same script after the CLI compile.

## Connect an IDE before the first message

1. Open a project, or open an existing session. Pi connects the one local IDE
   for that folder. You do not click a row. The project uses its saved default
   folder. The session uses its own working folder.
2. If several local IDEs match, Pi connects none of them. Click the IDE icon and
   select one. If none match, the icon stays disconnected.
3. Select code in that IDE. Hover over the icon to see the file and all selected ranges,
   for example, `package.json#L31,L35-L38,L42`. For multiple lines, the icon
   shows the total. Each line counts once. A blue icon marks a pending
   selection. After a message sends it, the icon shows a check and becomes dim.
4. Send your question. The next message does not attach the same selection again.
   Select new text, or clear the selection and select it again, to make a new
   pending selection. A later session in that same folder does not connect again.

All your tabs and sessions on the same machine with the same working folder
use one connection. Leaving the page does not disconnect it. To switch IDEs,
select a different row. To disconnect, click the connected row. Both actions
apply to all your sessions in that folder. After you disconnect, opening the
page again does not connect by itself. Select a row to connect again. A server
restart clears connections.

## Privacy

The server checks the message author's access to the session and device.
It uses the conversation's actual working folder. It does not use a parent
folder's connection. Each message uses only its author's IDE connection.
**In a shared session, other participants can see code the model quotes in a reply.**
Clear the selection or disconnect before you send sensitive material.

For each message, including the first, the adapter reads the selection at the
first model request in its conversation, not when you click Send. For a
queued message, this can be later. The model gets one extra text block if the
conversation has a pending selection or open file, in the same form as the CLI
selection reminder and naming the IDE. The adapter does not change the draft or
the stored message. A model response can quote the code. Clear the selection or
disconnect before sending if you do not want the model to receive it.

The adapter keeps each attached block in the conversation's session data so
later requests replay it onto the same message, also after the session's worker
restarts. The stored user message stays unchanged. An edited or compacted
message gets no block.

A selection is attached once for each change. After a request includes it, the
composer marks it sent and later messages in the same conversation omit it. If
the selection changes before the first request, the request reads the new one.
Clearing the selection, selecting new text, selecting it again after clearing,
switching IDEs, disconnecting, or losing access makes the selection pending
again for the next message. Each conversation keeps its own sent state. An
open file without a selected range also counts as a selection for this reminder.

Retries and tool calls in the same run use the same selection or no selection
if the first request had none. A selection change during the run does not alter
that request's block; the new selection is pending for the next message.
Switching IDEs, disconnecting, or losing access invalidates the snapshot and
clears the sent state. A later message reads the current selection.

## Removal

Delete the plugin from the Pi plugin list when that action is approved. Removing
the package from this repository does not change the published `pi-x-ide`
package.

## Limits

- The start screen lists IDEs for the saved project default only. A temporary
  **Change folder** choice does not update that preview. The new session uses
  only a connection for its actual working folder.
- A remote IDE host is out of scope. A project whose default folder is not on
  this device has no IDE list.
- The CLI `/ide` command, the TUI shortcut, Zed, and diagnostics stay on the
  CLI path.
