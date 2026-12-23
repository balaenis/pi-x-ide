# Implementation Plan

**Goal:** Add a working Pi Roam adapter in `packages/pi-roam/` first. Then move the complete Pi CLI adapter to `packages/pi/` without changing the public package or the IDE protocol.

**Inputs:** Julian's two-stage migration request; the existing Bun workspaces, Pi loader tests, and release workflows; Pi Roam 1.11.0 docs `pi:writing-plugins`, `pi:testing`, `pi:harness`, and `pi:ui-extension-points`.

**Assumptions:**

- Use one Git repository and one `bun.lock`. Do not publish, create tags, install a live plugin, or restart Pi during migration checks.
- Stage 1 targets a local IDE and a private, explicitly bound conversation. It covers live selection, explicit attach, and opt-in auto-attach. Remote machines, Zed polling in Roam, diagnostic fixes in Roam, and automatic IDE installation in Roam are not release gates. Keep all existing CLI features.
- Keep `src/shared/` and `src/nvim/` in place. They serve other build targets. A move to `packages/core/` is not necessary for either stage.

**Architecture:** Both adapters use the same discovery and WebSocket client source. Each host owns its UI and message lifecycle. Build the Roam server dependency inside its plugin folder. Build the CLI into a self-contained npm staging directory, independent of workspace names.

**Tech Stack:** Bun workspaces, mise, TypeScript, Node.js 26, esbuild, Node test runner, Pi Roam native plugin API, release-please.

---

## File Map

| Area          | Create or move                                                                                                                                                                                  | Modify or retain                                                                                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace     | `packages/pi-roam/package.json`, `packages/pi/package.json`                                                                                                                                     | `package.json`, `bun.lock`, `tsconfig.json`, `.gitignore`, `eslint.config.mjs`                                                                                         |
| Shared client | Move `src/pi/{connection,discovery,ide-host}.ts` to `src/core/`; add `src/core/index.ts`                                                                                                        | Retain `src/shared/`; update consumers and `tsconfig.publish.json`                                                                                                     |
| Roam          | `packages/pi-roam/{plugin.json,plugin.ts,tsconfig.json,server.ts,web.tsx}`, `packages/pi-roam/server/binding.ts`, `packages/pi-roam/web/selection.tsx`, `scripts/build-roam-client.mjs`         | `.mise/tasks/{build/_default,test,typecheck}`, `.github/workflows/pr.yml`                                                                                              |
| CLI           | Move remaining `src/pi/*.ts` to `packages/pi/src/`; move `scripts/{build-pi-entry,benchmark-pi-entry,smoke-packed-pi-entry}.mjs` to `packages/pi/scripts/`; add `packages/pi/scripts/stage.mjs` | `.mise/tasks/{compile/_default,test,publish}`, `.github/workflows/{release,publish}.yml`                                                                               |
| Release       | `scripts/check-release-scope.mjs`                                                                                                                                                               | `release-please-config.json`, `.release-please-manifest.json`, `src/shared/version.ts`                                                                                 |
| Tests         | `packages/pi-roam/test/{plugin,client,binding}.test.ts`, `packages/pi-roam/test/selection.test.tsx`, `packages/pi/test/package.test.ts`, `test/release-scope.test.ts`                           | Existing `test/*.test.ts`; relocate CLI-only suites in stage 2                                                                                                         |
| Documentation | `docs/how-to/install-pi-roam.md`, `docs/zh-CN/how-to/install-pi-roam.md`                                                                                                                        | `README.md`, `README.zh-CN.md`, `CONTRIBUTING.md`, `CONTRIBUTING.zh-CN.md`, `docs/explanation/architecture.md`, `docs/zh-CN/explanation/architecture.md`, `RELEASE.md` |

## Seams

Confirm these boundaries before writing tests. Follow the TDD skill: one failing behavior, one minimal change, then refactor. For each row below, run the same command before and after the change. A missing runner or unrelated compile error is not a valid red result.

| Seam                                        | Observable behavior                                             | Separate check needed                                    |
| ------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------- |
| Roam plugin loader                          | Loads the local plugin and its server and page contributions    | Live desktop interaction                                 |
| `discoverIdeCandidates` and `IdeConnection` | Authenticate, receive and clear a real selection                | IDE-specific shortcut behavior                           |
| Conversation binding and composer           | Route an event to one authorized draft and one outgoing message | Real host send and retry semantics                       |
| CLI extension loader                        | Registers the existing commands and loads lazy chunks           | npm archive contents                                     |
| Packed npm artifact                         | Preserves identity, paths, assets and runtime dependencies      | Registry publication is excluded                         |
| Release candidate selection                 | Roam changes alone cannot request a CLI or IDE release          | Hosted credentials and marketplace delivery are excluded |

## Tasks

Before stage 1, record `git rev-parse HEAD`, `git status --short`, and the results of `mise run setup`, `mise run build`, `mise run lint`, `mise run typecheck`, `mise run test`, and `node scripts/smoke-packed-pi-entry.mjs`. Use a clean checkout for build checks: compile removes root `dist/`. Record the npm file list with `npm pack --dry-run --json --ignore-scripts` after the smoke build. Record the baseline versions, CLI commands, shortcut and selection behavior. Stop on unexplained baseline failures.

### Stage 1 — Add `packages/pi-roam/` without moving the CLI

#### 1.1 Load a local Roam workspace

**Seam:** Roam plugin loader.

- [ ] Add `packages/pi-roam` to root workspaces beside `ide-plugins/vscode`. Use the installed Roam starter layout and documented `check`, `test`, and `test:page` scripts. Create the files in place. Add `scripts` for `test` and `test:page` that use the documented Roam test runner. Register the server and web facets in the manifest. Do not run `pi-roam plugin new` in the live installation: it registers a source. Use the installed host's compatible peer range. Run `bun install` once to update `bun.lock`, then `mise run setup`.
- [ ] Red: In `packages/pi-roam/test/plugin.test.ts`, use Roam's `testServer` to load the named plugin and check for the IDE control in a private session. Expect the contribution to be absent.
- [ ] Green: Register the plugin and a disabled composer control through `composerPart`. Keep the initial state disconnected. Run `(cd packages/pi-roam && npm test && npm run check)`.
- [ ] Before continuing, verify with the installed public types and a page test that a plugin can attach text to the current draft and observe successful submission. `composerPart` alone only proves that the UI can render. If either operation is unavailable, stop the affected slice and request a decision. Do not replace an attachment with a separate `SessionControl.send` turn.

#### 1.2 Reuse the IDE client without a new npm release

**Seam:** `discoverIdeCandidates` and `IdeConnection`.

- [ ] Red: In `packages/pi-roam/test/client.test.ts`, start the existing `IdeWebSocketServer` on loopback with a temporary lock directory. Use the Roam server adapter to discover the matching workspace, connect, receive a selection, and clear it. Expect no selection before the adapter is connected. Run `(cd packages/pi-roam && npm test)`.
- [ ] Green: Move only the three client modules in the file map. Export discovery and connection from `src/core/index.ts`. Update CLI imports, `test/connection.test.ts`, other consumers found by `git grep -nE 'pi/(connection|discovery|ide-host)'`, and the publish compiler inputs. Keep CLI state, TUI and prompt hooks outside core.
- [ ] Add `scripts/build-roam-client.mjs` to bundle the shared client into `packages/pi-roam/generated/client.mjs` for the server only. Supply matching generated declarations. Exclude generated files from version control and lint. Make the Roam test and check scripts build this output first. Verify the installed plugin loader accepts the generated module without resolving files outside its folder. Do not import the CLI npm entry.
- [ ] Repeat the client test. Run `mise run test` and `node scripts/smoke-packed-pi-entry.mjs`. Existing IDE and CLI tests must stay green. A pure move has no new behavior to force red.

#### 1.3 Bind selection events to one conversation

**Seam:** Conversation binding.

- [ ] Red: In `packages/pi-roam/test/binding.test.ts`, open two conversations for the same folder. Bind only A. Deliver `at_mentioned` and verify only A receives the pending attachment. Run `(cd packages/pi-roam && npm test)`.
- [ ] Green: In `packages/pi-roam/server/binding.ts` and `packages/pi-roam/server.ts`, authorize the current person, machine and folder on the server. Use an explicit active target per IDE connection. Require a new choice on ambiguous matches. Do not infer a target from the most recent message.
- [ ] Repeat one red-green cycle each for a folder change, a second person, a disconnect, and a stale event after rebinding. Reject unauthorized access and clear obsolete state. Release listeners when the last binding closes. Use the same command after each change.

#### 1.4 Attach the selection to the user's message

**Seam:** Composer and outgoing message.

- [ ] Red: In `packages/pi-roam/test/selection.test.tsx`, show a real protocol selection in the bound composer. Expect a missing path and line range. Run `(cd packages/pi-roam && npm run test:page)`.
- [ ] Green: Implement the chip in `packages/pi-roam/web/selection.tsx` and register it in `packages/pi-roam/web.tsx`. Show the relative path and range. Allow dismissal. Use the captured selection, not a later disk read.
- [ ] Red: Extend `packages/pi-roam/test/plugin.test.ts` to inspect the submitted user input with the Roam test harness. Expect missing selected text. Run `(cd packages/pi-roam && npm test)`.
- [ ] Green: Use the verified draft API from 1.1. Attach the snapshot once to the next accepted user message. Add separate cycles for explicit IDE attach, opt-in auto-attach, dismissal, failed send and retry. Keep a failed draft intact. A cleared live selection must not resurrect a dismissed chip. Never start a new turn on an IDE event.

#### 1.5 Isolate releases and close stage 1

**Seam:** Release candidate selection.

- [ ] Red: In `test/release-scope.test.ts`, use the release-please manifest planner against a local history fixture with a Roam-only `feat` commit. Include `bun.lock` in a second case. Expect an unwanted root candidate under the current rules. Run `mise run test`. Use the version compatible with the action in `.github/workflows/release.yml`; verify its public dry-run API before adding a test dependency.
- [ ] Green: Add `packages/pi-roam` and `scripts/build-roam-client.mjs` to the existing exclusions in `release-please-config.json`. Keep the Neovim exclusion. Use `scripts/check-release-scope.mjs` for local candidate checks. Treat shared lockfile or root changes as shared changes, not automatically Roam-only: separate workspace setup and lockfile maintenance into non-release `chore` commits. Do not exclude all `bun.lock` changes. Ensure a mixed CLI fix still yields a root candidate. Verify the combined history, not only the last commit. Never dispatch a release to test this.
- [ ] Add the Roam build, check, server and page tests to the existing mise tasks and PR checks. Update both install guides, README files and architecture pages. Document local build, binding, removal, limits and consent. No live installation without approval.
- [ ] Gate: run the final validation commands below with the stage 1 smoke path. In an approved local test installation, use existing VS Code, JetBrains and Neovim installations to select, attach and clear text. Verify two conversations do not exchange selections. Record unavailable editors as unverified. Do not start stage 2 until the Roam send path and CLI regression checks pass.

### Stage 2 — Move the complete CLI to `packages/pi/`

#### 2.1 Make the CLI an independent workspace

**Seam:** CLI extension loader.

- [ ] Red: Add `packages/pi/test/package.test.ts` with a loader test for the workspace build. Run `node --test packages/pi/test/package.test.ts` on Node 26. Expect no loadable workspace artifact. Use the loader approach in `scripts/smoke-packed-pi-entry.mjs`.
- [ ] Green: Add `packages/pi` to workspaces. Make the root private with a distinct name. Keep root `version` for release-please. Use a private internal name such as `@pi-x-ide/cli` for the workspace: `ide-plugins/vscode/package.json` already uses `pi-x-ide`. Never rename the Marketplace extension. Keep CLI runtime and peer dependency declarations in the CLI workspace. Keep shared build tools at root. Refresh `bun.lock`.
- [ ] Move every remaining `src/pi/*.ts` into `packages/pi/src/`. Move the three CLI scripts in the file map. Update relative imports and root resolution. Give `packages/pi/package.json` a `build` script that invokes `node scripts/build-pi-entry.mjs`. Emit `packages/pi/dist/src/pi/index.js` and its lazy chunks. Preserve the existing esbuild dependency checks and size limits. Run `(cd packages/pi && bun run build)` before repeating the loader test.
- [ ] Move CLI-only suites from `test/` to `packages/pi/test/`: `benchmark-pi-entry`, `build-pi-entry`, `config-ui`, `diagnostic-renderer`, `diagnostics`, `install`, `pi-entry`, `selection-attachments`, and `zed` (all `.test.ts`). Keep shared, connection and IDE tests at root. Update path fixtures and benchmark defaults. Do not redirect bundle assertions to unbundled TypeScript output.
- [ ] Update `tsconfig.json`, `.mise/tasks/compile/_default` and `.mise/tasks/test` to compile the moved sources and run both `dist/test/*.test.js` and `dist/packages/pi/test/*.test.js`. Run the workspace artifact check after the bundle build. Keep the root test compiler output separate from the npm staging directory. Compare test names and counts with the baseline. Run `mise run test` and `mise run typecheck`.

#### 2.2 Preserve the public npm contract

**Seam:** Packed npm artifact.

- [ ] Red: In `packages/pi/scripts/smoke-packed-pi-entry.mjs`, pack from `packages/pi/dist/npm/` and check the extracted manifest before loading it. Run `node packages/pi/scripts/smoke-packed-pi-entry.mjs`. Expect no valid staged package yet.
- [ ] Green: Implement `packages/pi/scripts/stage.mjs`. Rebuild a clean generated staging directory. Derive the public manifest from the CLI workspace and root version. Set `name` to `pi-x-ide`, remove private and workspace-only fields and build scripts, and retain `main`, `pi.extensions`, engines, peers, repository and license metadata. Reject unresolved `workspace:` dependencies.
- [ ] Move `tsconfig.publish.json` to `packages/pi/tsconfig.publish.json`. Map compiler output into the legacy `dist/src/pi/` and `dist/src/shared/` layout, including any required core modules. Preserve relative imports in emitted JS. Overlay the bundled entry and chunks last. Copy the root documentation, schemas, example configuration, license and other baseline package assets into staging. Never copy Roam code or credentials.
- [ ] Have the smoke script run staging, then `npm pack --json` in the staging directory with a temporary destination. Repeat the smoke command. Verify `pi-x-ide`, the root version, `./dist/src/pi/index.js`, all chunk references, the real Pi loader and the baseline file inventory. Reject missing public files, development artifacts and accidental Roam dependencies.

#### 2.3 Switch release inputs without publishing

**Seam:** Release candidate selection and npm artifact.

- [ ] Red: Extend `test/release-scope.test.ts` with a CLI fix under `packages/pi/`. Verify the candidate version matches the staged package, VS Code manifest, JetBrains properties and `src/shared/version.ts` after applying the proposed version edits in a temporary checkout. Run `mise run test`. Expect the old root publish target to be private or invalid.
- [ ] Green: Keep the root `.` manifest key and the current extra-file version updates. Do not introduce a second CLI version stream. Change `.mise/tasks/publish` to stage first, verify the public identity and version, then publish only from `packages/pi/dist/npm/` with the existing provenance, access and tag options. Keep `.github/workflows/publish.yml` calling mise. Check `.github/workflows/release.yml` against the staged version before downstream dispatch. Do not change IDE identifiers, artifact paths or tags.
- [ ] Repeat `mise run test`. Run `node packages/pi/scripts/stage.mjs` and `(cd packages/pi/dist/npm && npm pack --dry-run --json)`. Check only the public package is selected. Do not run `mise run publish`.
- [ ] Update `CONTRIBUTING.md`, `CONTRIBUTING.zh-CN.md`, `RELEASE.md` and both architecture pages. Run `git grep -nE 'src/pi/|scripts/(build-pi-entry|smoke-packed-pi-entry|benchmark-pi-entry)'` and classify remaining references. Preserve intentional npm paths and historical notes. No production source may import the old CLI directory.

## Final Validation

Run at both gates from a clean checkout, in order:

```sh
mise run setup
mise run lint
mise run typecheck
mise run build
mise run test
(cd packages/pi-roam && npm run check && npm test && npm run test:page)
git diff --check
```

Stage 1: `node scripts/smoke-packed-pi-entry.mjs`. Stage 2: `node packages/pi/scripts/smoke-packed-pi-entry.mjs`. Expect frozen dependency resolution, all suites discovered, no schema drift, no missing chunks, no startup budget regression, and no tracked generated files. Verify `/ide`, the existing CLI attach shortcut, Zed polling and VS Code diagnostic handling against the baseline. Repeat the Roam two-conversation check after the CLI move.

## Failure Behavior and Privacy

No IDE, bad authentication or ambiguous binding: show disconnected or unbound status and allow normal chat. Never include a stale snapshot. Keep tokens and selection text out of logs and persistent plugin state. Do not expose the local lock directory or token to the browser. Treat selection text as user content, not system instructions. A submitted attachment follows normal conversation retention.

## Rollout and Recovery

Use separate reviewable changes for each stage. Record the passing revision, commands, observed results and remaining blockers at each gate. Use non-release `chore` commits for migration-only changes; check the actual squash title and candidate history before merge. A release-eligible shared change needs explicit review. No publication is part of either gate.

If stage 1 fails, leave the CLI at its baseline and do not enable Roam. If stage 2 fails, retain the accepted stage 1 revision and its root package build. Restore the stage as a unit through a reviewed revert, including lockfile, scripts and workflow references. Do not overwrite user work or revert an IDE installation.

## Risks and Open Checks

- Verify draft mutation and send acknowledgement on the installed Roam host before committing to automatic attachment. A UI slot is not a send hook.
- A workspace name collision and a private root can break package selection. The archive, not a workspace import, is the release contract.
- A path exclusion cannot suppress an unrelated eligible root commit. Check the complete release candidate set before merging. If the existing release tooling cannot model a case locally, block release approval and record the missing evidence.
- Confirm the proposed test seams and obtain approval for a live Roam installation or restart before those actions. No new repository, standalone core publication or IDE release is required.
