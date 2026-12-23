# Implementation Plan

**Goal:** Keep the working Pi Roam adapter in `packages/pi-roam/`. Move the complete Pi CLI adapter to `packages/pi/` without changing the public package or the IDE protocol.

**Inputs:** Julian's two-stage migration request; repository baseline `5943403`, Pi loader tests and release workflows; Pi Roam 1.11.0 docs `pi:writing-plugins`, `pi:testing`, `pi:harness`, and `pi:ui-extension-points`.

**Assumptions:**

- Use one Git repository and one `bun.lock`. Do not publish, create tags, install a live plugin, or restart Pi during migration checks.
- Stage 1 is integrated. Julian approved local stage 2 work, not a release. Remote machines, Zed polling in Roam, diagnostic fixes in Roam, and automatic IDE installation in Roam are not release gates. Keep all existing CLI features.
- Keep `src/shared/` and `src/nvim/` in place. They serve other build targets. A move to `packages/core/` is not necessary for either stage.

**Architecture:** Both adapters use the same discovery and WebSocket client source. Each host owns its UI and message lifecycle. Build the Roam server dependency inside its plugin folder. Build the CLI into a self-contained npm staging directory, independent of workspace names.

**Tech Stack:** Bun 1.5.0 workspaces, mise, TypeScript (^7.1.2), Oxlint, Oxfmt, Node.js 26, esbuild, Node test runner, Pi Roam native plugin API, release-please.

---

## File Map

| Area      | Paths and purpose                                                                                                                                                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Workspace | `package.json`, `bun.lock`, `packages/pi/{package,tsconfig}.json`, `tsconfig.json`: workspace, dependency ownership and test compilation.                                                                                                        |
| CLI       | Move `src/pi/*.ts` to `packages/pi/src/`. Move `scripts/{build-pi-entry,benchmark-pi-entry,smoke-packed-pi-entry}.mjs` to `packages/pi/scripts/`. Add `stage.mjs` there. Move `tsconfig.publish.json` to `packages/pi/`.                         |
| Checks    | `.mise/tasks/{compile/_default,build/_default,typecheck,test}`, `.github/workflows/pr.yml`: build, check and test. Check `.oxlintrc.json`, `.oxfmtrc.json` and `.gitignore` for relocated files and generated output.                            |
| Tests     | `packages/pi/test/package.test.ts` and moved CLI tests. Split `test/{connection,shared}.test.ts`. Keep shared and IDE tests at root.                                                                                                             |
| Release   | `scripts/check-release-scope.mjs`, `test/release-scope.test.ts`, `release-please-config.json`, `.release-please-manifest.json`, `.mise/tasks/publish`, `.github/workflows/{release,publish}.yml`: one release stream and a verified npm package. |
| Guides    | `CONTRIBUTING.md`, `CONTRIBUTING.zh-CN.md`, `RELEASE.md`, `docs/{,zh-CN/}explanation/architecture.md`; update both READMEs if instructions change.                                                                                               |

## Stage 1 — Integration status and regression contract

- [x] `src/core/` provides discovery and the WebSocket client. `scripts/build-roam-client.mjs` builds the Roam dependency without the CLI entry. Keep `src/{core,shared,nvim}/` in place.
- [x] `packages/pi-roam/server/directories.ts` shares a connection by person, machine and normalized folder. Project and session pages connect one match, ask for a choice for several, and stay disconnected for none. Respect explicit disconnects.
- [x] The native composer shows the preview. `packages/pi-roam/worker/context.ts` uses the sender's authorized selection on the first model request for each accepted human input, including the initial input in private and shared sessions. Freeze an empty selection too. Do not modify drafts or history. Keep retries and tool turns isolated from later selections.
- [ ] Release isolation is **not proven**. `packages/pi-roam/test/release-scope.test.ts` expects the planner to be unavailable. Replace this check in 2.4. Do not treat it as evidence of isolation.

The original binding and draft proposals are superseded. See `docs/plans/2026-12-24-pi-roam-selection-context-plan.md`. Report live editor checks separately from automated tests.

## Seams

| Interface                          | What the check proves                             | Separate evidence                         |
| ---------------------------------- | ------------------------------------------------- | ----------------------------------------- |
| Pi extension loader                | Commands register and lazy chunks load            | Published file inventory and startup cost |
| Extracted npm archive              | Identity, dependencies, paths and assets          | Registry delivery excluded                |
| Local release-please planner       | Candidate selection and version edits             | Hosted dispatch and credentials excluded  |
| Roam server, worker and page tests | Authorized connection reuse and message snapshots | Desktop interaction excluded              |

## Stage 2 — Move the CLI to `packages/pi/`

Use the TDD skill. For each new behavior run the specified command before and after the minimal change. A runner error is not a valid red result. For pure moves, preserve passing tests. Keep each substage reviewable. Never push an intermediate state.

### 2.0 Record the baseline

- [ ] Record `git rev-parse HEAD`, `git status --short`, `node -v` and `bun -v`. Use a clean checkout. The compiler clears root `dist/`. Do not overwrite other work. Run the common checks in Final Validation.
- [ ] Run `node scripts/smoke-packed-pi-entry.mjs`, then `npm pack --dry-run --json --ignore-scripts` and `node scripts/benchmark-pi-entry.mjs --entry dist/src/pi/index.js`. Record public metadata, files, entry and total sizes, loader timing, test names and counts by suite. Normalize only generated chunk hashes in comparisons. Record CLI commands and shortcuts. Stop for unexplained failures.
- [ ] Run `node scripts/check-release-scope.mjs`. Record the known exit 2 separately. This blocks release approval, not local CLI work. Do not commit generated archives or baseline logs.

### 2.1 Create a working CLI workspace

- [ ] Loader red: add `packages/pi/test/package.test.ts`. Run `node --test packages/pi/test/package.test.ts` on Node 26. Assert the workspace bundle exists and registers `/ide` via the real loader used by the smoke script. Expect a missing workspace artifact.
- [ ] Green: register private `@pi-x-ide/cli` in root workspaces. Keep the public root manifest until staging works. Add `packages/pi/tsconfig.json` extending root. Declare CLI runtime dependencies and peers in `packages/pi/package.json`. Keep build tools and dependencies used by root code, including `effect` and `ws` for `src/core/`, resolvable without incidental hoisting. Refresh `bun.lock` with `bun install`, then run `mise run setup`.
- [ ] Move the build script. Use one build implementation with explicit source and output paths. Initially build from the current entry into `packages/pi/dist/src/pi/index.js` and its chunks. Preserve the existing root compile and prepack outputs until their callers switch. Update script callers and test fixtures together. Run `(cd packages/pi && bun run build)` then repeat the loader test and `mise run test`.

### 2.2 Move CLI sources and tests

- [ ] Move all 18 current CLI modules. Point esbuild and its metafile entry check at `packages/pi/src/index.ts`. Keep the host external-edge checks, lazy loading and the 100 KiB entry and 1.5 MiB total limits. Move the benchmark script and update its callers. Use an explicit `--entry` argument.
- [ ] Move `test/{benchmark-pi-entry,build-pi-entry,config-ui,diagnostic-renderer,diagnostics,install,pi-entry,selection-attachments,zed}.test.ts` to `packages/pi/test/`. Move CLI reconnect, runtime, context, safety and UI cases from `test/{connection,shared}.test.ts` there. Keep core and protocol tests at root. Update fixtures relative to compiled test paths. Test the actual bundle, not the output of `tsc`, for loader and chunk assertions.
- [ ] Include CLI sources and tests in root TypeScript compilation without including Roam. Update mise tasks to build the bundle before tests. Run `mise run typecheck` and `mise run test`. The latter must run `node --test dist/test/*.test.js dist/packages/pi/test/*.test.js` plus both Roam suites. Compare names with 2.0. Check `git grep -n 'packages/pi/' -- src/core src/shared src/nvim` for reverse dependencies (expect none).
- [ ] Keep 2.2 and 2.3 together for integration. Do not publish from the old root after the source move. Do not add a second permanent packaging path.

### 2.3 Preserve the public npm contract

**Seam:** Packed npm artifact.

- [ ] Red: Move `scripts/smoke-packed-pi-entry.mjs` to `packages/pi/scripts/`. In that script, replace `bun pm pack` with `npm pack --json`, pack from `packages/pi/dist/npm/` and check the extracted manifest before loading it. Run `node packages/pi/scripts/smoke-packed-pi-entry.mjs`. Expect no valid staged package yet.
- [ ] Green: Implement `packages/pi/scripts/stage.mjs`. Rebuild a clean generated staging directory. Derive the public manifest from the CLI workspace and root version. Set `name` to `pi-x-ide`, remove private and workspace-only fields and build scripts, and retain `type`, `main`, `pi.extensions`, `pi.image`, keywords, files, engines, runtime dependencies, peers and public metadata. Reject unresolved `workspace:` dependencies.
- [ ] Move `tsconfig.publish.json` to `packages/pi/tsconfig.publish.json`. Map compiler output into the legacy `dist/src/pi/` and `dist/src/shared/` layout, including any required core modules. Preserve relative imports in emitted JS. Overlay the bundled entry and chunks last. Copy the root documentation, schemas, example configuration, license and other baseline package assets into staging. Do not ship Roam runtime code, development files or credentials. Keep the existing public guides.
- [ ] Have the smoke script run staging, then `npm pack --json` in the staging directory with a temporary destination. Repeat the smoke command. Verify `pi-x-ide`, the root version, `./dist/src/pi/index.js`, all chunk references, the real Pi loader and the baseline file inventory. Reject missing public files, development artifacts and accidental Roam dependencies.

- [ ] Verify relative imports from **all** shipped modules after relocation. A directory copy does not rewrite imports. One option is to compile a temporary legacy source tree with the shared and core imports adjusted before emit. Keep test output, bundle output and staging separate. A clean stage must work without a previous compile.
- [ ] After smoke passes, make the root private with a distinct name. Keep root `version`, tooling and shared dependencies. Remove obsolete public entry fields and root `prepack`. Keep `ide-plugins/vscode/package.json` identity unchanged. Refresh the lockfile and repeat setup, smoke and `(cd packages/pi/dist/npm && npm pack --dry-run --json)`. Confirm this selects only the public artifact.

### 2.4 Verify release selection and switch CI inputs

- [ ] Planner red: replace the expected-failure test in `packages/pi-roam/test/release-scope.test.ts` with a root suite at `test/release-scope.test.ts`. Require a successful local plan with no candidate for a Roam-only feature. `mise run test` must fail because the script returns 2.
- [ ] Green: verify the public planner API and compatibility with `googleapis/release-please-action@v5` before adding a dependency. Use the real planner in `scripts/check-release-scope.mjs` with local history fixtures, not a copy of the exclusion logic. Repeat `mise run test` and `node scripts/check-release-scope.mjs`. If unavailable, report the blocker and do not enable the publish switch or weaken the test.
- [ ] Add one case at a time with the same commands: Roam plus separate lockfile maintenance `chore` yields no candidate; a CLI fix under `packages/pi/` alone or mixed with Roam yields one root candidate. Check full history, including eligible root changes. Do not exclude all lockfile changes. Preserve Neovim exclusions.
- [ ] Apply proposed edits in a temporary checkout. Check the root `.` version stream, manifest, staged npm version, `ide-plugins/vscode/package.json`, `ide-plugins/jetbrains/gradle.properties` and `src/shared/version.ts` agree. Check tag format remains `v<version>`. Do not edit actual release versions or create a tag.
- [ ] Add the packed smoke check to PR checks through mise. In `release.yml`, validate the tagged checkout and staged version **before** `dispatch-publish`. The parallel VSIX check cannot guard dispatch. Pass the verified release ref separately from the npm channel. In `publish.yml`, use that ref for automated checkout and retain manual channel selection.
- [ ] Make `.mise/tasks/publish` stage and verify identity and version before publishing only from `packages/pi/dist/npm/`. Keep provenance, public access and `NPM_TAG`. Test the verification step with valid and mismatched staged versions using `mise run test`. A mismatch must fail before publication. Never run `mise run publish` or dispatch a workflow during validation.

### 2.5 Close the migration

- [ ] Update the guides in the file map, including `pi -e ./packages/pi/src/index.ts` for development. Keep `pi install npm:pi-x-ide` unchanged. Run `git grep -nE 'src/pi/|scripts/(build-pi-entry|smoke-packed-pi-entry|benchmark-pi-entry)'`. Classify legacy archive paths and historical notes separately from obsolete references.
- [ ] Run Final Validation. Compare CLI registration, selection shortcuts, Zed polling, diagnostics and Roam behavior with 2.0. Confirm same-folder connection reuse, sender isolation, first input and frozen snapshots. Mark any unavailable live checks unverified.

## Final Validation

Run these common checks at baseline and completion:

```sh
mise run setup
mise run lint
mise run typecheck
mise run build
mise run test
git diff --check
```

At completion also run:

```sh
node packages/pi/scripts/smoke-packed-pi-entry.mjs
node packages/pi/scripts/benchmark-pi-entry.mjs --entry packages/pi/dist/src/pi/index.js
node scripts/check-release-scope.mjs
git status --short
```

Require frozen dependency resolution, all suites discovered, unchanged public behavior, no schema drift, no missing chunks, no tracked generated output and no unexplained startup regression. Report evidence, failed checks and unresolved risks by substage.

## Failure Behavior, Privacy and Recovery

Keep the last verified revision available. Stop the affected step on an invalid archive, missing release evidence or a version mismatch. Finish independent checks. Never log IDE credentials or selection text. Do not change the protocol, live installation or running Roam process. Do not send real messages.

Use scoped local commits with non-release `chore` titles for migration work. Do not push, publish, tag or dispatch. Review complete release history before merge. Recovery requires a reviewed revert of the affected migration changes, including the lockfile and workflows. Never revert other work.
