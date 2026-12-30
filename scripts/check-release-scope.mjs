// ABOUTME: Plans one local release fixture with the release-please manifest planner.
// ABOUTME: Proves Roam-only history opens no root candidate and never writes the repository.
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Manifest } from "release-please/build/src/manifest.js";
import { LocalReleaseScm } from "./local-release-scm.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE_SHA = "base";

const FIXTURES = {
  "roam-only": [{ sha: "roam", message: "feat: add a Roam-only control", files: ["packages/pi-roam/server.ts"] }],
  "roam-lock-chore": [
    { sha: "lock", message: "chore: refresh the lockfile", files: ["bun.lock"] },
    { sha: "roam", message: "feat: add a Roam-only control", files: ["packages/pi-roam/server.ts"] },
  ],
  "cli-fix": [{ sha: "cli", message: "fix: correct CLI reconnect", files: ["packages/pi/src/reconnect.ts"] }],
  "cli-fix-with-roam": [
    {
      sha: "mixed",
      message: "fix: correct CLI reconnect",
      files: ["packages/pi/src/reconnect.ts", "packages/pi-roam/server.ts"],
    },
  ],
  "nvim-only": [{ sha: "nvim", message: "feat: adjust Neovim", files: ["ide-plugins/nvim/lua/pi-x-ide.lua"] }],
  "lockfile-fix": [{ sha: "lockfix", message: "fix: correct the lockfile", files: ["bun.lock"] }],
  history: [
    { sha: "roam-new", message: "feat: add a Roam-only control", files: ["packages/pi-roam/server.ts"] },
    { sha: "cli-old", message: "fix: correct CLI reconnect", files: ["packages/pi/src/reconnect.ts"] },
    { sha: "root-old", message: "fix: correct shared protocol parsing", files: ["src/shared/protocol.ts"] },
  ],
};

export async function releasedVersion(root = REPO_ROOT) {
  const manifest = JSON.parse(await readFile(join(root, ".release-please-manifest.json"), "utf8"));
  const version = manifest["."];
  if (typeof version !== "string" || version.length === 0) {
    throw new Error("Release manifest has no root version");
  }
  return version;
}

export async function planFixture(name, root = REPO_ROOT) {
  const commits = FIXTURES[name];
  if (!commits) throw new Error(`Unknown release fixture ${name}`);
  const version = await releasedVersion(root);
  const scm = new LocalReleaseScm(
    root,
    [...commits, { sha: BASE_SHA, message: `chore: release ${version}`, files: ["package.json"] }],
    [
      {
        id: 1,
        tagName: `v${version}`,
        sha: BASE_SHA,
        url: `https://example.invalid/releases/v${version}`,
        notes: "",
      },
    ],
  );
  const manifest = await Manifest.fromManifest(
    scm,
    "main",
    "release-please-config.json",
    ".release-please-manifest.json",
  );
  const pullRequests = await manifest.buildPullRequests();
  return pullRequests.map((pullRequest) => ({
    version: pullRequest.version?.toString(),
    tag: `v${pullRequest.version?.toString()}`,
    title: pullRequest.title?.toString?.() ?? String(pullRequest.title ?? ""),
    updates: pullRequest.updates ?? [],
  }));
}

export async function versionsAfterUpdates(updates, root = REPO_ROOT) {
  const paths = [
    "package.json",
    "ide-plugins/vscode/package.json",
    "ide-plugins/jetbrains/gradle.properties",
    "ide-plugins/winc/plugin.json",
    "src/shared/version.ts",
  ];
  const versions = {};
  for (const path of paths) {
    const before = await readFile(join(root, path), "utf8");
    const update = updates.find((item) => item.path === path);
    const after = update ? update.updater.updateContent(before) : before;
    versions[path] = readVersion(path, after);
    if (after !== before && path === "package.json") {
      const actual = await readFile(join(root, path), "utf8");
      if (actual !== before) throw new Error("Release planning wrote package.json");
    }
  }
  return versions;
}

function readVersion(path, content) {
  if (path.endsWith("package.json") || path.endsWith("plugin.json")) return JSON.parse(content).version;
  if (path.endsWith("gradle.properties")) return content.match(/^pluginVersion=(.+)$/m)?.[1];
  return content.match(/PI_X_IDE_VERSION = "([^"]+)"/)?.[1];
}

async function main() {
  const fixture = process.argv[2] ?? "roam-only";
  const candidates = await planFixture(fixture);
  if (fixture === "roam-only" && candidates.length !== 0) {
    throw new Error(`Roam-only history opened ${candidates.length} release candidate(s)`);
  }
  console.log(
    JSON.stringify({ fixture, candidates: candidates.map(({ version, tag, title }) => ({ version, tag, title })) }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
