// ABOUTME: Stages the public package and checks every release version stream before publication.
// ABOUTME: A mismatch fails here, before npm publish or workflow dispatch.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function assertReleaseIdentity(identity, expectedVersion) {
  const fields = [
    ["root", identity.root],
    ["manifest", identity.manifest],
    ["staged", identity.stagedVersion],
    ["vscode", identity.vscode],
    ["jetbrains", identity.jetbrains],
    ["shared", identity.shared],
  ];
  for (const [name, version] of fields) {
    if (version !== expectedVersion) {
      throw new Error(`${name} version ${version} does not match ${expectedVersion}`);
    }
  }
  if (identity.stagedName !== "pi-x-ide") {
    throw new Error(`staged package name ${identity.stagedName} is not pi-x-ide`);
  }
}

async function readIdentity() {
  const root = JSON.parse(await readFile(join(REPO_ROOT, "package.json"), "utf8"));
  const manifest = JSON.parse(await readFile(join(REPO_ROOT, ".release-please-manifest.json"), "utf8"));
  const staged = JSON.parse(await readFile(join(REPO_ROOT, "packages/pi/dist/npm/package.json"), "utf8"));
  const vscode = JSON.parse(await readFile(join(REPO_ROOT, "ide-plugins/vscode/package.json"), "utf8"));
  const gradle = await readFile(join(REPO_ROOT, "ide-plugins/jetbrains/gradle.properties"), "utf8");
  const shared = await readFile(join(REPO_ROOT, "src/shared/version.ts"), "utf8");
  return {
    root: root.version,
    manifest: manifest["."],
    stagedName: staged.name,
    stagedVersion: staged.version,
    vscode: vscode.version,
    jetbrains: gradle.match(/^pluginVersion=(.+)$/m)?.[1],
    shared: shared.match(/PI_X_IDE_VERSION = "([^"]+)"/)?.[1],
  };
}

async function main() {
  await run(process.execPath, [join(REPO_ROOT, "packages/pi/scripts/stage.mjs")], REPO_ROOT);
  const identity = await readIdentity();
  const tagged = process.env.TAG_NAME?.replace(/^v/, "");
  assertReleaseIdentity(identity, tagged || identity.root);
  if (tagged && identity.root !== tagged) {
    throw new Error(`root version ${identity.root} does not match release tag v${tagged}`);
  }
  console.log(`Staged release ${identity.stagedName}@${identity.stagedVersion} matches ${tagged ? `v${tagged}` : "the root version"}`);
}

function run(command, args, cwd) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { cwd, stdio: "inherit", env: process.env });
    child.on("error", rejectPromise);
    child.on("close", (code) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`${command} ${args.join(" ")} failed (${code})`));
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
