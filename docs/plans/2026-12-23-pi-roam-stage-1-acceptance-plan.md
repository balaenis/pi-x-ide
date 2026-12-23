# Implementation Plan

**Goal:** Fix the stage 1 review findings and prove that an authorized IDE selection reaches exactly one accepted Pi Roam message.

**Inputs:** [Migration plan, stage 1](2026-12-23-pi-roam-monorepo-plan.md#stage-1--add-packagespi-roam-without-moving-the-cli), review of the working tree at `1143931`, and Julian's follow-up request.

**Assumptions:** Julian approved TypeScript `7.1.1-rc` in `packages/pi-roam/package.json`. Keep it. This exception does not apply to other dependencies. Stage 2, publication, commits, live plugin installation and restarts are outside this authorization.

**Architecture:** The server owns authorization, the IDE connection, the active conversation and one pending snapshot. The production composer observes authorized state and applies a snapshot to the user's own draft. Only successful submission consumes it. IDE events never create turns.

**Tech Stack:** Existing Bun workspace, mise, Node 26, Pi Roam 1.11.0, React, esbuild, release-please.

## Handoff and file map

The working tree contains uncommitted stage 1 work, including untracked files. Preserve it. Run `git status --short` and `git rev-parse HEAD` before work. The previous 9 server and 5 page tests passed with existing generated files, but the actual server returned constant disconnected state. A direct call to `bind` with the same session and conversation and a new person and folder returned the previous person's text. Start with these failures. Do not repeat the migration from scratch.

| Area            | Implementation                                                                                                                                                 | Evidence                                                                                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Binding and IDE | `packages/pi-roam/server/binding.ts`, `packages/pi-roam/server/ide-client.ts`                                                                                  | `packages/pi-roam/test/binding.test.ts`, `packages/pi-roam/test/client.test.ts`                                                                                        |
| Host            | `packages/pi-roam/contract.ts`, `packages/pi-roam/server.ts`, `packages/pi-roam/web.tsx`, `packages/pi-roam/messages.ts`, `packages/pi-roam/web/selection.tsx` | `packages/pi-roam/test/plugin.test.ts`, `packages/pi-roam/test/draft-api.test.tsx`, `packages/pi-roam/test/selection.test.tsx`                                         |
| Build           | `scripts/build-roam-client.mjs`, `tsconfig.roam-client.json`, `.mise/tasks/build/_default`, `.github/workflows/pr.yml`                                         | `packages/pi-roam/test/client.test.ts`, clean build and plugin check                                                                                                   |
| Release         | Create `scripts/check-release-scope.mjs`; update `release-please-config.json` only if needed                                                                   | Extend `packages/pi-roam/test/release-scope.test.ts`                                                                                                                   |
| User guidance   | Create `docs/how-to/install-pi-roam.md` and `docs/zh-CN/how-to/install-pi-roam.md`                                                                             | Check links and behavior in `README.md`, `README.zh-CN.md`, `packages/pi-roam/README.md`, `docs/explanation/architecture.md`, `docs/zh-CN/explanation/architecture.md` |

## Seams

- Binding: caller identity and pending snapshot across rebinds; does not prove host authorization.
- IDE client: real loopback discovery, events and transport loss; does not prove UI routing.
- Production plugin: authorized control and composer through accepted user input; a test-only facet or callback cannot establish this.
- Build and release: clean artifacts and actual local candidate planning; no live publishing.

## Tasks

Use the TDD skill. Confirm seams before tests. For each behavior, run its command before and after the fix. Record the failing assertion, then the passing result. Work one behavior at a time. A missing prerequisite is not a valid red result.

### 1. Verify the host submission boundary first — P0

**Seam:** Production plugin. Run `(cd packages/pi-roam && npm run test:page)`.

- [ ] In `test/draft-api.test.tsx` under the Roam package, exercise the real web facet. Verify that the plugin can distinguish an accepted send from a rejected send. The current probe owns `Composer.send`; its array of submissions is not evidence of plugin acknowledgement.
- [ ] Check the installed public host types and `pi:ui-extension-points`, `pi:harness`, `pi:testing`. Record the exact supported API and event that indicate acceptance. If unavailable, mark task 5 blocked, ask Julian for a decision and continue independent fixes. Do not emulate success with insertion, timeouts, draft clearing or a second server turn.

### 2. Prevent stale or cross-person reads — P0

**Seam:** Binding. Run `(cd packages/pi-roam && npm test)`.

- [ ] Bind A, deliver text, then bind B to the same session and conversation without calling disconnect. Assert B reads nothing. Repeat with only the machine or folder changed. Verify old-generation events cannot repopulate the new target.
- [ ] Replace the multi-key map with one pending snapshot scoped to the active binding generation. Centralize reset on rebind, choice, folder change, disconnect and close. Clear pending state before notifying subscribers. Release the last listener on close. Verify another conversation and a previous owner cannot read the snapshot.

### 3. Select the correct IDE and clear on transport loss — P1

**Seam:** IDE client. Run `(cd packages/pi-roam && npm test)`.

- [ ] Use the existing loopback server. Offer only an unrelated workspace (`matchLength === 0`), then two equally valid matches. Expect no connection in the first case and an explicit choice in the second. Reject nonlocal targets for stage 1. Preserve CLI discovery behavior.
- [ ] Close the server after a selection without calling client disconnect. Assert the snapshot clears and status changes. Handle `onDisconnected`, connection failure and stale callbacks from replaced sockets. Verify a late event cannot change a newer connection.
- [ ] Send `selection_changed`, `at_mentioned` and `selection_cleared` separately. Retain event intent so explicit attach works with auto-attach off. Verify the captured path, line range and text, not a reread of disk.

### 4. Connect the production facets securely — P0

**Seam:** Production plugin. Run `(cd packages/pi-roam && npm test && npm run test:page)`.

- [ ] Load the actual plugin with `testServer`. Start disconnected, bind private conversation A through the public control, and receive a loopback selection. Expect an enabled, connected control and the captured snapshot in A only. This currently fails because `server.ts` serves constants.
- [ ] Implement bind, unbind and opt-in auto-attach in the contract and real button. Derive person, private session membership, conversation, machine and folder from authorized host state. Reject unauthorized, shared, remote or mismatched targets before connecting. Do not trust page-provided identity or paths. Wire the real client and binding into the server. Close the socket and listeners on release.
- [ ] Test A and B in one folder, a second person, permission loss and folder change. Assert no selection reaches an unbound target and normal chat still works. Verify the production web facet shows the relative path and range. Keep tokens and text out of logs and persistent plugin state.

### 5. Prove exactly-once attachment — P0

**Seam:** Production plugin. Requires task 1. Run `(cd packages/pi-roam && npm test && npm run test:page)`.

- [ ] Use the real server and web facets for acceptance evidence. Keep isolated component tests only as supplementary coverage. Inspect the accepted user input, not just the textbox. With auto off, a normal selection must not alter the draft. An explicit IDE attach must add the snapshot once without sending.
- [ ] With auto on, change A to B before send. Include B once, not both snapshots. Preserve the person's own draft. Dismiss or clear before send and verify no obsolete text is submitted. A dismissed chip must not reappear from a stale event.
- [ ] Reject the first submission, retry successfully, then send a second ordinary message. Expect one snapshot on the accepted retry and none on the second message. A new explicit request for identical text must work. Consume only the generation accepted, not a newer selection. Do not treat `insert()` as acceptance.

### 6. Build from source and remove duplicate declarations — P1

**Seam:** Build. Run `mise run build` in a clean disposable checkout containing all stage 1 changes, including untracked sources, with no prior generated output. Before running any test or precheck, run `(cd packages/pi-roam && npm --ignore-scripts run check)` and verify `node -e "import('./packages/pi-roam/generated/client.mjs')"` from root.

- [ ] First show that the build alone misses the bundle. Add the existing `build:client` script to the mise build. Ensure PR checks cover the build before tests regenerate outputs.
- [ ] Re-export compiler-generated types instead of copying class signatures and export lists. Verify `IdeWebSocketServer.clientCount` and the typed initial selection callback against `src/shared/ide-server.ts`. Confirm the plugin loads without runtime imports from the CLI source tree. Repeat the clean build checks.

### 7. Verify release isolation and installation guidance — P1

**Seam:** Release planner. Run `(cd packages/pi-roam && npm test)` and `node scripts/check-release-scope.mjs` once the local runner exists.

- [ ] Use the actual compatible release-please manifest planner with local history fixtures. Verify a positive CLI control and a negative Roam-only control. Demonstrate that omitting the Roam exclusion in the fixture causes an unwanted candidate. Do not use config array membership as the acceptance test.
- [ ] Cover a Roam feature alone, Roam plus separate lockfile maintenance (`chore`), a feature touching shared files, and mixed history with a CLI fix. The first two must not create a root candidate. Shared changes need explicit review. The CLI fix must remain eligible. Never suppress all lockfile changes or dispatch a workflow. If local planning is unavailable, record the blocker instead of declaring release isolation verified.
- [ ] Write both installation guides, link them from both READMEs and correct the architecture descriptions. Cover build, local installation, consent, binding, explicit and auto modes, disconnect, removal, privacy and limitations. Check the instructions against the actual controls.

## Final validation and rollout

Run from root in a clean copy of the complete change. Do not reset or clean the shared working tree.

```sh
mise run setup
mise run lint
mise run build
(cd packages/pi-roam && npm --ignore-scripts run check)
mise run typecheck
mise run test
(cd packages/pi-roam && npm run check && npm test && npm run test:page)
node scripts/check-release-scope.mjs
node scripts/smoke-packed-pi-entry.mjs
git diff --check
```

Record versions, test counts, exact failures and the archive loader result. Verify CLI `/ide`, shortcut, Zed and diagnostics have no regressions. With separate approval, test existing VS Code, JetBrains and Neovim installations against two private conversations. Record each editor's attach, clear, retry and isolation result. No editor release is needed.

Return a task-by-task evidence table with **passed**, **failed**, **blocked** or **not run**. State which tests used production facets. If live checks lack approval, report **implementation ready for live verification**, not **stage 1 complete**. If a required automated check fails or a host capability is missing, keep stage 1 open. Do not start stage 2. On failure leave the live plugin disabled and preserve the current CLI build and user work.
