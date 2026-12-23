# Implementation Plan

**Goal:** Give the model the authorized IDE selection as one extra text block in the correct human input, including the first project send, without changing the draft or transcript.

**Inputs:** Julian's content-array decision, `src/pi/context.ts:45-67,170-180`, `docs/plans/2026-12-23-pi-roam-project-preconnect-plan.md`, and local Roam 1.11.0 Harness experiments. This is the Stage 1 handoff from `1c863d3`. Check `git status --short` and `git rev-parse --short HEAD`. Keep all work in progress, including untracked preconnect files.

**Assumptions:** Append the block. No fixed index is required. Keep the snapshot for this run only. Do not add persistent history replay, new settings, or UI changes. Use the selection at send, not a later selection. Treat uncertain attribution as a blocker, not permission to guess.

**Architecture:** The server authorizes and freezes one selection for a proven send. The session worker resolves the placed human input and adds a block to a copy of its model message in `GenerationTask.beforeRequest`. Both ordinary and first sends must use the same projection and authorization rules.

**Tech Stack:** Pi Roam public v1 facets, Pi Durable via the worker API, TypeScript, Node test runner, Bun workspace, mise.

---

## File Map

Paths below are relative to `packages/pi-roam/` unless marked repo root.

- Create `worker.ts` for `HarnessPlugins` registration and `worker/context.ts` for input resolution, projection and run cleanup.
- Modify `contract.ts` and `server.ts` for a worker-only snapshot request. Create `server/snapshot.ts` for bounded, in-memory send associations. Reuse `server/place.ts`, `server/binding.ts` and `server/ide-client.ts` for access, scope and captured text. Reuse the existing formatter in `src/shared/format.ts` (repo root) through `scripts/build-roam-client.mjs` (repo root) if needed by the facet bundle. Do not edit generated files.
- Modify `server/project-control.ts` and `web.tsx` only for a verified handoff. Do not change the approved footer.
- Create `test/context.test.ts` and `test/send.test.ts`. Extend `test/bind.test.ts`, `test/preconnect.test.ts` and `test/preconnect.test.tsx` for authorization and lifecycle cases.
- Update `docs/how-to/install-pi-roam.md` and `docs/zh-CN/how-to/install-pi-roam.md` (repo root) together.

## Seams

1. Harness submission to recording provider and stored entries: only the intended content array changes in the request.
2. Server snapshot contract: only the correct worker can read a verified send under current permissions.
3. Production `AgentConversation.submit` to provider: the real composition of server and worker uses the correct selection despite delays.
4. Project start composer to first model request: only the sending mount transfers its snapshot.

## Tasks

Use the TDD skill. Run each task's command from the repo root before and after each behavior. Record the red assertion and green result. A loader or type error is not a behavioral failure. Use only public imports. Inspect host sources under `packages/pi-roam/node_modules/@earendil-works/pi-roam/` as evidence, not plugin dependencies.

### 1. Project one human input into the provider request

**Seam 1 — `test/context.test.ts`, `worker/context.ts`, `worker.ts`.** Run red and green: `(cd packages/pi-roam && npm test)`.

- [ ] Red: use `Harness.open`, `MemoryStorage`, `createRegistry`, `createModels`, `fauxProvider`, `inputDraft` and a controlled selection value at the projection boundary. Show that the provider lacks the additional block. Record the original input and compare the stored entry after settlement.
- [ ] Green: install a named `defineExtension` via `HarnessPlugins` with `hook(GenerationTask, ...)`. Read `api.snapshot(LiveDoc, api.conversationId, context).run` with absent-state checks. For each `run.inputs` ID read `Harness.submission(id, context)` then `status(context)`. Require a placed input of this conversation, `api.entry(record.entry, context)`, `INPUT_ENTRY` and a person from `inputAuthor`. Exclude agent, child and automatic runs. Use `WorkerRuntime.session` and `SessionHarness` where needed. Check `plugins/harness/contract.worker.ts` and `plugins/providers/cache-warming.ts`.
- [ ] Copy the message list and the uniquely identified user message. Preserve every existing block in order, including sender, chat, mentions and images. Normalize string content to a text block. Append one formatted text block with path, range and captured text. No extra message, system prompt or transcript entry. Never deduce identity from text, time, `run.first` or the last user index. Object identity worked in memory; verify it through the production stack before relying on it. If not unique, skip.
- [ ] Red then green: identical prompts with different entry IDs, a tool round, repeated request attempts, no selection and a later input. Expect one copy per eligible request, none on unrelated inputs. Keep the same decision, including absence, across attempts. Clear run state on `onRunEnd`, cancellation and disposal. Do not store code in Durable memo.

### 2. Authorize a send-bound snapshot

**Seam 2 — `test/bind.test.ts`, `contract.ts`, `server.ts`, `server/snapshot.ts`.** Run red and green: `(cd packages/pi-roam && npm test)`.

- [ ] First trace the available public send identity from `plugins/transcript/session-composer.tsx` through `plugins/sessions/agent-conversation.ts` and `plugins/harness/runtime.ts`. Check author-scoped request IDs. Identify a trusted way to freeze A at submission and bind it to the accepted input. A placed entry proves acceptance, not which selection existed at send. If no public path proves this, report the exact missing signal before exposing any snapshot reader. Continue independent tasks.
- [ ] Red: use `testServer` and the existing loopback `IdeWebSocketServer`. Select A, submit, select B before the worker reads. Expect A, not B. Green: implement a private worker-to-server operation using the verified binding. Derive the session from the authenticated worker principal, not caller-supplied IDs. Independently validate human authorization, exact conversation, private workspace, local folder, device access and binding generation. Never grant a worker access to another person's `IdeControl` state.
- [ ] Red then green: deny mismatched people, sessions, conversations, revoked access, rebinds, stale connections and rejected sends. Drop unclaimed state on failure, expiry or invalidation. Recheck access before reuse. Never return tokens or place code in logs, project previews or public state.

### 3. Prove automatic injection in a real session

**Seam 3 — `test/send.test.ts`, `worker.ts`, `worker/context.ts`, `server.ts`.** Run red and green: `(cd packages/pi-roam && npm test)`.

- [ ] Red: load the actual plugin with Roam testing APIs, bind the loopback IDE, submit through the host as a person and inspect the recording model and history. See `src/api/v1/testing/test-harness.ts` in the host. Do not call the hook directly or manually seed a send association in this test.
- [ ] Green: connect the verified server operation to the installed worker extension. Assert one additional block, unchanged message count and unchanged stored input. Test a queued send, a second identical prompt after clearing the selection and two conversations. The next send must not inherit a prior snapshot. A passing isolated Harness test does not satisfy this gate.

### 4. Transfer the first project send safely

**Seam 4 — `test/preconnect.test.ts`, `test/preconnect.test.tsx`, `test/send.test.ts`, `server/project-control.ts`, `web.tsx`, `server/snapshot.ts`.** Run red and green: `(cd packages/pi-roam && npm test && npm run test:page)`.

- [ ] Red: two start composers for the same person and project hold different selections. Submit one through the host. Expect only its selection in the first provider request, even if the preview unmounts first.
- [ ] Trace `plugins/coding/start-composer.tsx`, `plugins/transcript/contract.web.ts` and `plugins/transcript/handed-sends.tsx` (`requestId: send.id`). Green only with a public, exact link from the sending mount to this accepted send. Verify the destination person, project, session, conversation and actual local folder. Transfer once and release abandoned state. Do not infer ownership from project, path, timing, a lone mount or last activity.
- [ ] Red then green: cancel, failed creation, changed folder and concurrent tabs. Expect no cross-draft reuse. If the host hides the required link, keep preview-only behavior and report this gate as blocked. Do not replace the composer, inject a hidden mention or intercept DOM events.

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

Missing, expired, ambiguous or unauthorized selection: leave the model request unchanged. Preserve normal submission and cancellation. Do not fetch the latest selection as a substitute. Treat code as user data, never as system instructions. A model answer can quote code; the guarantee concerns the original input, not generated output.

## Open Questions

Does Roam 1.11.0 expose an authoritative submission-time association for ordinary sends and the sending mount for first sends? These are separate proof gates. If either is unavailable, document the missing public contract and request a decision before changing the product behavior. Do not ship a weaker fallback or call Stage 1 complete.
