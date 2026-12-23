// ABOUTME: Proves the release-please planner ignores Roam-only history and keeps one root version.
// ABOUTME: Applies candidate edits only in memory, never to the repository or a tag.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CHECK_SCRIPT = join(ROOT, "scripts/check-release-scope.mjs");
const VERIFY_SCRIPT = join(ROOT, "scripts/verify-staged-release.mjs");

interface PlannedRelease {
  version: string;
  tag: string;
  updates: Array<{ path: string; updater: { updateContent: (content: string) => string } }>;
}

async function loadCheck(): Promise<{
  planFixture: (name: string, root?: string) => Promise<PlannedRelease[]>;
  versionsAfterUpdates: (updates: PlannedRelease["updates"], root?: string) => Promise<Record<string, string>>;
}> {
  return import(pathToFileURL(CHECK_SCRIPT).href) as Promise<{
    planFixture: (name: string, root?: string) => Promise<PlannedRelease[]>;
    versionsAfterUpdates: (updates: PlannedRelease["updates"], root?: string) => Promise<Record<string, string>>;
  }>;
}

async function loadVerify(): Promise<{
  assertReleaseIdentity: (identity: Record<string, string>, expectedVersion: string) => void;
}> {
  return import(pathToFileURL(VERIFY_SCRIPT).href) as Promise<{
    assertReleaseIdentity: (identity: Record<string, string>, expectedVersion: string) => void;
  }>;
}

void test("roam-only planning succeeds with no release candidate", async () => {
  const result = await execFileAsync(process.execPath, [CHECK_SCRIPT], { cwd: ROOT, windowsHide: true });
  assert.match(result.stdout, /"fixture":"roam-only"/);
  assert.match(result.stdout, /"candidates":\[\]/);
});

void test("a Roam change plus a lockfile chore opens no candidate", async () => {
  const { planFixture } = await loadCheck();
  assert.deepEqual(await planFixture("roam-lock-chore", ROOT), []);
});

void test("a Neovim-only change opens no candidate", async () => {
  const { planFixture } = await loadCheck();
  assert.deepEqual(await planFixture("nvim-only", ROOT), []);
});

void test("a CLI fix opens one root candidate and keeps every version stream together", async () => {
  const { planFixture, versionsAfterUpdates } = await loadCheck();
  const before = await readFile(join(ROOT, "package.json"), "utf8");
  const [candidate] = await planFixture("cli-fix", ROOT);
  assert.ok(candidate);
  assert.equal(candidate.version, "1.21.1");
  assert.equal(candidate.tag, "v1.21.1");
  const versions = await versionsAfterUpdates(candidate.updates, ROOT);
  assert.deepEqual(new Set(Object.values(versions)), new Set(["1.21.1"]));
  assert.equal(await readFile(join(ROOT, "package.json"), "utf8"), before);
});

void test("a CLI fix mixed with Roam still opens one root candidate", async () => {
  const { planFixture } = await loadCheck();
  const candidates = await planFixture("cli-fix-with-roam", ROOT);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.tag, "v1.21.1");
});

void test("a lockfile fix is not excluded from the root release", async () => {
  const { planFixture } = await loadCheck();
  const candidates = await planFixture("lockfile-fix", ROOT);
  assert.equal(candidates.length, 1);
});

void test("older eligible root and CLI fixes still open one candidate after a newer Roam commit", async () => {
  const { planFixture } = await loadCheck();
  const candidates = await planFixture("history", ROOT);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.version, "1.21.1");
});

void test("staged release verification accepts one version and rejects a mismatch", async () => {
  const { assertReleaseIdentity } = await loadVerify();
  const identity = {
    root: "1.21.0",
    manifest: "1.21.0",
    stagedName: "pi-x-ide",
    stagedVersion: "1.21.0",
    vscode: "1.21.0",
    jetbrains: "1.21.0",
    shared: "1.21.0",
  };
  assert.doesNotThrow(() => assertReleaseIdentity(identity, "1.21.0"));
  assert.throws(
    () => assertReleaseIdentity({ ...identity, stagedVersion: "9.9.9" }, "1.21.0"),
    /staged version 9.9.9 does not match 1.21.0/,
  );
});
