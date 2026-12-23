# Implementation Plan

**Goal:** Let a person select a matching local IDE and preview its live selection from the Pi Roam project start screen before sending a message or creating a session.

**Inputs:** Julian's `Work on Pi X Ide` screenshot, the existing read-only adapter, and Pi Roam 1.11.0. Handoff to @hi from `1c863d3`. Check `git status --short` and `git rev-parse --short HEAD` first. Preserve concurrent changes.

**Assumptions:** The new control targets the project's saved default folder. It does not claim to follow a temporary `Change folder` override. The preview shows file and line metadata, not code. Do not change the CLI, the IDE protocol, the approved footer style, or the current message submission behavior. No installation, restart, publication, commit, or stage 2 migration.

**Architecture:** Use the existing conversation control when a session exists. Before creation, use a separate, short-lived project control authorized by the server for one person and one mounted composer. Share the existing picker and `RoamIdeClient`. Stop the preview when its scope expires; never infer a session from its project or the latest message.

**Tech Stack:** Bun workspace, mise, TypeScript, Pi Roam public v1 APIs, React, Node test runner and the existing loopback IDE server.

## Evidence and file map

- Host reference only, under `packages/pi-roam/node_modules/@earendil-works/pi-roam/`: `plugins/coding/project.ts:38-52` creates project defaults. `plugins/coding/start-composer.tsx:138-147,205-228,244,278-281` separates saved defaults from the temporary pick. The footer gets `where.workspace`, not `shownFolder`. `plugins/sessions/nearest-defaults.ts` shows how to identify the defaults' home. Verify public exports against the installed version. Do not import host internals.
- Modify `packages/pi-roam/server/place.ts` for project authorization, `packages/pi-roam/contract.ts` for the project control, and `packages/pi-roam/server.ts` for its lifecycle. Reuse `packages/pi-roam/server/ide-client.ts` and its candidate IDs, matching and disconnect handling.
- Modify `packages/pi-roam/web.tsx`, `packages/pi-roam/web/status.tsx` and `packages/pi-roam/messages.ts` for scope routing and localized feedback. Keep `packages/pi-roam/web/status.module.css` unchanged unless needed for the scope label.
- Create `packages/pi-roam/test/preconnect.test.ts` and `packages/pi-roam/test/preconnect.test.tsx`. Reuse patterns in `packages/pi-roam/test/bind.test.ts` and `packages/pi-roam/test/status.test.tsx`. Keep existing session tests.
- Update `docs/how-to/install-pi-roam.md` and `docs/zh-CN/how-to/install-pi-roam.md` together.

## Seams

1. Server project control: a person can list and choose only authorized local candidates without a session.
2. Production start-screen footer: the existing picker and live status work with a workspace alone. No draft mutation or session creation.
3. Lifetime boundary: simultaneous drafts, scope changes and late events cannot exchange selection data. Existing conversation authorization stays authoritative.

## Tasks

Use the TDD skill. Confirm seams before writing tests. Run the command in each task before and after each behavior. Record the failing assertion and the green result. Do not treat missing tooling or a type error as a behavioral failure.

### 1. Resolve the project default on the server

**Seam 1.** Run `(cd packages/pi-roam && npm test)`.

- [ ] Red: In `test/preconnect.test.ts` under the adapter, use `testServer`, a real Coding Project with a temporary local folder, and `IdeWebSocketServer`. No `SessionWorkspace` exists. With two unrelated IDE roots only the matching IDE must appear. Current session-only control cannot list it.
- [ ] Green: Add `ProjectIdeControl` alongside `IdeControl`. Use a workspace ID and a per-mount identifier; validate the authenticated person separately. Use the public `Project` kind, `Workspace`, `ThingsList` and `SessionDefaultsKind.contract` to resolve the project's own visible folder default under the caller. Check presence, local `ThisDevice` and `machineAccess` with `machineAnswer` at this workspace, as in `server/place.ts`. Release all references. Never use a page path, a project display name, a parent fallback or `process.cwd()` as authority.
- [ ] Add one negative case per cycle: no project, inherited defaults only, scratch/null, remote, missing membership, denied device use and unrelated IDE. Refuse before discovery where permission or location is unknown. Do not leak other workspace paths from multi-root locks. Preserve the existing IDE match rules and explicit choice when ambiguous.

### 2. Connect and preview without a session

**Seams 1 and 3.** Run `(cd packages/pi-roam && npm test)`.

- [ ] Red: Select a listed IDE, broadcast a range, clear it, and disconnect. Expect connected state, relative path and line range, then no stale preview. Assert listing alone does not connect. Reject an ID taken from a different project.
- [ ] Green: Implement `list`, `connect` and `unbind` on the new control. Revalidate identity, current default, machine permission and candidate on connect. Use the real loopback client. Return only display metadata and opaque IDs; exclude selection text, lock paths, host, port and token. Do not reuse the session control's `text` field or persist snapshots. Use supported ephemeral host state and disposal hooks.
- [ ] Red then green: test two drafts of one project, two people, revoked access, project default changes, lost socket, unmount during connect and late events from a previous generation. Keep state isolated per authorized caller and draft. Revoke access and close listeners and sockets on invalidation, including last hold release. If the host cannot guarantee isolation, fail closed and report the exact blocker.

### 3. Enable the existing picker in the project footer

**Seam 2.** Run `(cd packages/pi-roam && npm run test:page)`.

- [ ] Red: In `test/preconnect.test.tsx` render the production web facet with `where.workspace` only. Opening `⧉` should list IDEs instead of showing “Open a session to choose an IDE”. Verify the initial draft remains untouched.
- [ ] Green: Route by session presence, not by a fake conversation ID. Keep session loading distinct from the project start screen. Replace the picker's conversation-only guard with an explicit available scope and stable scope key. Use `useNearestDefaults` for presentation where useful, never for authorization. Do not query IDEs until the picker opens. Bind only after a row click.
- [ ] Display a localized **Project default folder** hint and the authorized target directory before connection. Do not describe this as the current temporary folder. If a public API exposes an override, invalidate a mismatched preview. If not, keep the explicit default-folder label visible in the picker and tooltip, including after `Change folder`. A non-project or unsupported target must explain why it is unavailable. Do not scrape the DOM or replace the global composer.
- [ ] Verify `⧉` for one line, `⧉ N` for multiple lines, path/range on hover, active-row disconnect, empty state, retry, Escape and focus restoration. Keep title, hover, pressed colors and alignment unchanged. No selection text in the DOM.

### 4. Switch scopes safely and document limits

**Seams 2 and 3.** Run `(cd packages/pi-roam && npm test && npm run test:page)`.

- [ ] Red: Change project A to B with A's list pending. Then transition to a real session. Verify no stale rows, preview or late socket callbacks. A cancelled or failed first send that leaves the same start composer mounted must not be treated as session creation.
- [ ] Green: On scope change clear picker state, invalidate late requests and dispose of the old binding. In a real session always resolve the actual conversation location through `requireConversationPlace`. If the host supplies a verified one-to-one draft-to-session handoff, reauthorize and reconnect the selected IDE only on an exact location match. Otherwise require explicit reconnection, document that limit and report it. Never transfer by project alone. Do not send a message to force a session.
- [ ] Update both installation guides with the pre-send flow, default versus temporary directory, expiry and reconnect behavior. Explain that preview does not attach code to the first message.

## Final validation and handoff

```sh
mise run setup
mise run lint
mise run typecheck
mise run test
(cd packages/pi-roam && npm run check && npm test && npm run test:page)
git diff --check
```

Expect passing project and existing session tests. Check that no IDE plugin, CLI protocol, dependency version or release workflow changed. If live testing needs installation or restart, ask Julian first. Manual check: open a project start page, connect without sending, select and clear text, change projects, confirm isolation in two tabs, then verify a real session uses its own directory. Do not submit a live message without permission.

Report each gate as passed, failed, blocked or not run. Include exact files, test results and any remaining host limits. Continue independent tasks when blocked. Never claim automatic first-message attachment, seamless transfer or temporary-folder tracking without evidence.
