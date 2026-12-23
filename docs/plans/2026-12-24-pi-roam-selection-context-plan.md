# Implementation Plan

**Goal:** Give the model the authorized IDE selection as one extra text block in the correct human input, including the first project send, without changing the draft or transcript.

**Inputs:** Julian's content-array decision, `src/pi/context.ts:45-67,170-180`, `docs/plans/2026-12-23-pi-roam-project-preconnect-plan.md`, and local Roam 1.11.0 Harness experiments. This is the Stage 1 handoff from `3a11c84` with the first Harness slice in the working tree. Check `git status --short` and `git rev-parse --short HEAD`. Keep all work in progress, including untracked preconnect files.

**Assumptions:** Append the block. No fixed index is required. Keep the snapshot for this run only. Do not add persistent history replay, new settings, or UI changes. Julian approved capture at the first model request for each accepted human input, including queued inputs. The send button is not the capture boundary. Treat uncertain attribution as a blocker, not permission to guess.

**Architecture:** Julian approved one server connection per person, machine and normalized working directory. This supersedes the per-mount ownership and handoff rules in the preconnect plan. A project view uses its saved default. The worker checks the actual conversation folder and the author's permissions on each request. Julian approved both private and shared sessions. Use only the message author’s IDE connection. Snapshot identity stays per input, not per directory.

**Tech Stack:** Pi Roam public v1 facets, Pi Durable via the worker API, TypeScript, Node test runner, Bun workspace, mise.

---

## File Map

Paths below are relative to `packages/pi-roam/` unless marked repo root.

- Create `worker.ts` for `HarnessPlugins` registration and `worker/context.ts` for input resolution, projection and run cleanup.
- Modify `contract.ts` and `server.ts` for a worker-only snapshot request. Create `server/snapshot.ts` for bounded, in-memory binding lookups. Reuse `server/place.ts`, `server/binding.ts` and `server/ide-client.ts` for access, scope and captured text. Reuse the existing formatter in `src/shared/format.ts` (repo root) through `scripts/build-roam-client.mjs` (repo root) if needed by the facet bundle. Do not edit generated files.
- Create `server/directories.ts` for server-owned channels. Modify `server/project-control.ts` and `web.tsx` to observe them without replacing the composer. Reuse the comparison path helper through `src/core/index.ts` (repo root).
- Create `test/context.test.ts` and `test/send.test.ts`. Extend `test/bind.test.ts`, `test/preconnect.test.ts` and `test/preconnect.test.tsx` for authorization and lifecycle cases.
- Update `docs/how-to/install-pi-roam.md` and `docs/zh-CN/how-to/install-pi-roam.md` (repo root) together.

## Seams

1. Harness submission to recording provider and stored entries: only the intended content array changes in the request.
2. Server snapshot contract: only the correct worker can read the matching active selection under current permissions.
3. Production `AgentConversation.submit` to provider: the real composition of server and worker uses the correct selection despite delays.
4. Project start composer to first model request: a matching directory remains connected after the project view closes. No draft or session handoff is needed.

## Tasks

Use the TDD skill. Run each task's command from the repo root before and after each behavior. Record the red assertion and green result. A loader or type error is not a behavioral failure. Use only public imports. Inspect host sources under `packages/pi-roam/node_modules/@earendil-works/pi-roam/` as evidence, not plugin dependencies.

### 1. Project one human input into the provider request

**Seam 1 — `test/context.test.ts`, `worker/context.ts`, `worker.ts`.** Run red and green: `(cd packages/pi-roam && npm test)`.

- [ ] Red: use `Harness.open`, `MemoryStorage`, `createRegistry`, `createModels`, `fauxProvider`, `inputDraft` and a controlled selection value at the projection boundary. Show that the provider lacks the additional block. Record the original input and compare the stored entry after settlement.
- [ ] Green: install a named `defineExtension` via `HarnessPlugins` with `hook(GenerationTask, ...)`. Read `api.snapshot(LiveDoc, api.conversationId, context).run` with absent-state checks. For each `run.inputs` ID read `Harness.submission(id, context)` then `status(context)`. Require a placed input of this conversation, `api.entry(record.entry, context)`, `INPUT_ENTRY` and a person from `inputAuthor`. Exclude agent, child and automatic runs. Use `WorkerRuntime.session` and `SessionHarness` where needed. Check `plugins/harness/contract.worker.ts` and `plugins/providers/cache-warming.ts`.
- [ ] Copy the message list and the uniquely identified user message. Preserve every existing block in order, including sender, chat, mentions and images. Normalize string content to a text block. Append one formatted text block with path, range and captured text. No extra message, system prompt or transcript entry. Never deduce identity from text, time, `run.first` or the last user index. Object identity worked in memory; verify it through the production stack before relying on it. If not unique, skip.
- [ ] Red then green: identical prompts with different entry IDs, a tool round, repeated request attempts, no selection and a later input. Expect one copy per eligible request, none on unrelated inputs. Keep the same decision, including absence, across attempts. Clear run state on `onRunEnd`, cancellation and disposal. Do not store code in Durable memo.

### 2. Authorize a first-request snapshot

**Seam 2 — `test/bind.test.ts`, `contract.ts`, `server.ts`, `server/snapshot.ts`.** Run red and green: `(cd packages/pi-roam && npm test)`.

- [ ] Use the placed entry and author from task 1. Do not require a page request ID or a submit hook. Scope the decision to the worker session, conversation, run and entry. Freeze the first result even when disconnected, empty or unavailable. On later attempts validate the binding without reading new text. Drop the block on revocation; never replace it with another selection.
- [ ] Red: use `testServer` and the existing loopback `IdeWebSocketServer`. Select A, submit, select B before the worker reads. Expect B, not A. Select C after the first request. A retry and a tool round must still show B. If B was empty, both must omit the block. Green: implement a private worker-to-server operation using the verified binding. Derive the session from the authenticated worker principal, not caller-supplied IDs. Independently validate human authorization, exact conversation, workspace access, local folder, device access and binding generation. Never grant a worker access to another person's `IdeControl` state.
- [ ] Red then green: deny mismatched people, sessions, conversations, revoked access, rebinds, stale connections and rejected sends. Drop unclaimed state on failure, expiry or invalidation. Recheck access before reuse. Never return tokens or place code in logs, project previews or public state.

### 3. Prove automatic injection in a real session

**Seam 3 — `test/send.test.ts`, `worker.ts`, `worker/context.ts`, `server.ts`.** Run red and green: `(cd packages/pi-roam && npm test)`.

- [ ] Red: load the actual plugin with Roam testing APIs, bind the loopback IDE, submit through the host as a person and inspect the recording model and history. See `src/api/v1/testing/test-harness.ts` in the host. Do not call the hook directly or manually seed a send association in this test.
- [ ] Green: connect the verified server operation to the installed worker extension. Assert one additional block, unchanged message count and unchanged stored input. Test a queued send, a second identical prompt after clearing the selection and two conversations. The next send must not inherit a prior snapshot. A passing isolated Harness test does not satisfy this gate.

### 4. Reuse the directory connection on the first request

**Seam 4 — `test/preconnect.test.ts`, `test/preconnect.test.tsx`, `test/send.test.ts`, `test/project.ts`, `server/directories.ts`, `server/project-control.ts`, `web.tsx`, `server/snapshot.ts`.** Run red and green: `(cd packages/pi-roam && npm test && npm run test:page)`.

- [x] Connect through the project control and release it. Use the default shared session and a private session in the same folder. Verify the model sees the selection without another bind and the stored input stays clean.
- [x] Share the socket across two views. Switch IDEs and disconnect from either. Keep other people and other folders separate. Recheck permissions, location and generation on reuse.
- [x] Verify a second session reads the updated selection, not the first input's frozen block. A different working directory receives none. Do not use a project name, parent directory or last active session to guess a match.

## Final Validation

- Update both install guides with verified behavior, model data disclosure, retention and unsupported cases. Do not claim a blocked feature. Run from repo root:

```sh
mise run lint
mise run typecheck
mise run test
(cd packages/pi-roam && npm run check && npm test && npm run test:page)
git diff --check
```

Expect all checks to pass. Review new files and `git status --short`. Report each seam separately with red/green evidence, exact changed paths, unresolved host constraints and skipped checks. Do not commit, publish, install, restart Roam, send live messages, change the host or IDE protocol, or start Stage 2.

## Failure Behavior and Privacy

Missing, expired, ambiguous or unauthorized selection: leave the model request unchanged. Preserve normal submission and cancellation. Do not capture a later selection on retry, recovery or a tool round. Treat code as user data, never as system instructions. A model answer can quote code; the guarantee concerns the original input, not generated output.

## Remaining validation

The test host runs the real facets with a recording provider and a loopback IDE. A live check of the installed plugin, including the native start-screen send, requires separate permission.
