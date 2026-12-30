// ABOUTME: Proves the release-please planner ignores Roam-only history and keeps one root version.
// ABOUTME: Applies candidate edits only in memory, never to the repository or a tag.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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
  readReleaseIdentity: (root: string) => Promise<Record<string, string>>;
}> {
  return import(pathToFileURL(VERIFY_SCRIPT).href) as Promise<{
    assertReleaseIdentity: (identity: Record<string, string>, expectedVersion: string) => void;
    readReleaseIdentity: (root: string) => Promise<Record<string, string>>;
  }>;
}

async function loadStage(): Promise<{
  createPublicManifest: (
    rootManifest: { version: string },
    cliManifest: { version?: string },
  ) => { name: string; version: string };
}> {
  return import(pathToFileURL(join(ROOT, "packages/pi/scripts/stage.mjs")).href) as Promise<{
    createPublicManifest: (
      rootManifest: { version: string },
      cliManifest: { version?: string },
    ) => { name: string; version: string };
  }>;
}

async function applyCandidate(updates: PlannedRelease["updates"]): Promise<string> {
  const temp = await mkdtemp(join(tmpdir(), "pi-x-ide-release-"));
  const paths = new Set(updates.map((update) => update.path));
  paths.add("packages/pi/package.json");
  for (const rel of paths) {
    try {
      await mkdir(dirname(join(temp, rel)), { recursive: true });
      await cp(join(ROOT, rel), join(temp, rel));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  for (const update of updates) {
    const target = join(temp, update.path);
    let before: string;
    try {
      before = await readFile(target, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    await writeFile(target, update.updater.updateContent(before));
  }
  return temp;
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
  const currentVersion = (JSON.parse(before) as { version: string }).version;
  const [candidate] = await planFixture("cli-fix", ROOT);
  assert.ok(candidate);
  assert.notEqual(candidate.version, currentVersion);
  assert.equal(candidate.tag, `v${candidate.version}`);
  const versions = await versionsAfterUpdates(candidate.updates, ROOT);
  assert.deepEqual(new Set(Object.values(versions)), new Set([candidate.version]));
  assert.equal(await readFile(join(ROOT, "package.json"), "utf8"), before);
});

void test("a CLI fix stages the next public version from the root package alone", async () => {
  const beforeRoot = await readFile(join(ROOT, "package.json"), "utf8");
  const beforeCli = await readFile(join(ROOT, "packages/pi/package.json"), "utf8");
  const currentVersion = (JSON.parse(beforeRoot) as { version: string }).version;
  const { planFixture } = await loadCheck();
  const { createPublicManifest } = await loadStage();
  const { assertReleaseIdentity, readReleaseIdentity } = await loadVerify();
  const [candidate] = await planFixture("cli-fix", ROOT);
  assert.ok(candidate);
  assert.notEqual(candidate.version, currentVersion);
  assert.equal(candidate.tag, `v${candidate.version}`);

  const temp = await applyCandidate(candidate.updates);
  try {
    const nextRoot = JSON.parse(await readFile(join(temp, "package.json"), "utf8")) as { version: string };
    const nextCli = JSON.parse(await readFile(join(temp, "packages/pi/package.json"), "utf8")) as { version?: string };
    assert.equal(nextRoot.version, candidate.version);
    assert.equal(nextCli.version, (JSON.parse(beforeCli) as { version?: string }).version);
    const staged = createPublicManifest(nextRoot, nextCli);
    assert.equal(staged.name, "pi-x-ide");
    assert.equal(staged.version, candidate.version);
    await mkdir(join(temp, "packages/pi/dist/npm"), { recursive: true });
    await writeFile(join(temp, "packages/pi/dist/npm/package.json"), `${JSON.stringify(staged, null, 2)}\n`);
    assertReleaseIdentity(await readReleaseIdentity(temp), candidate.version);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  assert.equal(await readFile(join(ROOT, "package.json"), "utf8"), beforeRoot);
  assert.equal(await readFile(join(ROOT, "packages/pi/package.json"), "utf8"), beforeCli);
});

void test("a CLI fix mixed with Roam still opens one root candidate", async () => {
  const { planFixture } = await loadCheck();
  const currentVersion = (JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as { version: string })
    .version;
  const candidates = await planFixture("cli-fix-with-roam", ROOT);
  assert.equal(candidates.length, 1);
  assert.notEqual(candidates[0]?.version, currentVersion);
  assert.equal(candidates[0]?.tag, `v${candidates[0]?.version}`);
});

void test("a lockfile fix is not excluded from the root release", async () => {
  const { planFixture } = await loadCheck();
  const candidates = await planFixture("lockfile-fix", ROOT);
  assert.equal(candidates.length, 1);
});

void test("older eligible root and CLI fixes still open one candidate after a newer Roam commit", async () => {
  const { planFixture } = await loadCheck();
  const currentVersion = (JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as { version: string })
    .version;
  const candidates = await planFixture("history", ROOT);
  assert.equal(candidates.length, 1);
  assert.notEqual(candidates[0]?.version, currentVersion);
  assert.equal(candidates[0]?.tag, `v${candidates[0]?.version}`);
});

void test("staged release verification accepts one version and rejects a mismatch", async () => {
  const { assertReleaseIdentity } = await loadVerify();
  const identity = {
    root: "0.0.0",
    manifest: "0.0.0",
    stagedName: "pi-x-ide",
    stagedVersion: "0.0.0",
    vscode: "0.0.0",
    jetbrains: "0.0.0",
    winc: "0.0.0",
    shared: "0.0.0",
  };
  assert.doesNotThrow(() => assertReleaseIdentity(identity, "0.0.0"));
  assert.throws(
    () => assertReleaseIdentity({ ...identity, stagedVersion: "9.9.9" }, "0.0.0"),
    /staged version 9.9.9 does not match 0.0.0/,
  );
});
