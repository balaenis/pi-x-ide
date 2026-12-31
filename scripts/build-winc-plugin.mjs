// ABOUTME: Compiles the Winc code plugin as standalone binaries and builds installable plugin ZIPs.
// ABOUTME: Default builds the host platform; --target=all builds every Winc target and stamps main.binaries.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";

const production = process.argv.includes("--production");
const compileAll = process.argv.includes("--target=all");

const pluginDir = "plugins/winc";
const manifestPath = join(pluginDir, "plugin.json");
const hostBinDir = join(pluginDir, ".winc-bin");
const outDir = "dist/winc-plugin";
const binariesDir = "dist/winc-binaries";
const entryPoint = "src/winc/main.ts";
const binaryName = "pi-x-ide-winc";
const binariesRepository = "balaenis/pi-x-ide";
const binariesReleaseTag = process.env.WINC_BINARIES_TAG || "winc-binaries";

const TARGETS = [
  { key: "macos-arm64", bun: "bun-darwin-arm64", ext: "" },
  { key: "macos-x64", bun: "bun-darwin-x64", ext: "" },
  { key: "linux-arm64", bun: "bun-linux-arm64", ext: "" },
  { key: "linux-x64", bun: "bun-linux-x64", ext: "" },
  { key: "windows-arm64", bun: "bun-windows-arm64", ext: ".exe" },
  { key: "windows-x64", bun: "bun-windows-x64", ext: ".exe" },
];

const PLUGIN_FILES = ["plugin.json", "README.md", "locales/en-US.json", "locales/zh-CN.json"];

// Local wall-clock time keeps the DOS timestamp identical in every timezone.
const FIXED_MTIME = new Date(2020, 0, 1, 0, 0, 0);
const FILE_ATTRS = { os: 3, attrs: 0o100644 << 16, mtime: FIXED_MTIME };
const EXEC_ATTRS = { os: 3, attrs: 0o100755 << 16, mtime: FIXED_MTIME };

function hostTargetKey() {
  const os = { darwin: "macos", linux: "linux", win32: "windows" }[process.platform];
  const arch = { arm64: "arm64", x64: "x64" }[process.arch];
  return os && arch ? `${os}-${arch}` : undefined;
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} exited with code ${code}`));
    });
  });
}

async function compileBinary(target, stagingDir) {
  const targetDir = join(stagingDir, target.key);
  await mkdir(targetDir, { recursive: true });
  const binaryPath = join(targetDir, `${binaryName}${target.ext}`);
  const args = ["build", "--compile", `--target=${target.bun}`, entryPoint, "--outfile", binaryPath];
  if (production) args.push("--minify");
  await run("bun", args);
  await chmod(binaryPath, 0o755).catch(() => undefined);
  return binaryPath;
}

async function writeBinaryArchive(target, binaryPath) {
  const filename = `${binaryName}${target.ext}`;
  const archive = zipSync({ [filename]: [new Uint8Array(await readFile(binaryPath)), EXEC_ATTRS] }, { level: 6 });
  const sha256 = createHash("sha256").update(archive).digest("hex");
  const assetName = `${binaryName}-${target.key}-${sha256.slice(0, 16)}.zip`;
  await mkdir(binariesDir, { recursive: true });
  const archivePath = join(binariesDir, assetName);
  await writeFile(archivePath, archive);
  console.log(`  binary archive ${archivePath} (${(archive.length / (1024 * 1024)).toFixed(1)} MiB)`);
  return {
    url: `https://github.com/${binariesRepository}/releases/download/${binariesReleaseTag}/${assetName}`,
    sha256,
    size: archive.length,
  };
}

async function writePluginZip(target, binaryPath) {
  const filename = `${binaryName}${target.ext}`;
  const files = {};
  for (const relative of PLUGIN_FILES) {
    files[relative] = [new Uint8Array(await readFile(join(pluginDir, relative))), FILE_ATTRS];
  }
  files[`.winc-bin/${filename}`] = [new Uint8Array(await readFile(binaryPath)), EXEC_ATTRS];
  const archive = zipSync(files, { level: 6 });
  await mkdir(outDir, { recursive: true });
  const zipPath = join(outDir, `${binaryName}-${target.key}.zip`);
  await writeFile(zipPath, archive);
  console.log(`  plugin zip ${zipPath} (${(archive.length / (1024 * 1024)).toFixed(1)} MiB)`);
}

async function stageHostBinary(target, binaryPath) {
  await mkdir(hostBinDir, { recursive: true });
  const destination = join(hostBinDir, `${binaryName}${target.ext}`);
  await copyFile(binaryPath, destination);
  await chmod(destination, 0o755).catch(() => undefined);
  console.log(`  host binary ${destination}`);
}

function formatBinariesProperty(binaries) {
  const keys = TARGETS.map((target) => target.key).filter((key) => binaries[key]);
  const lines = ['    "binaries": {'];
  for (const [index, key] of keys.entries()) {
    const entry = binaries[key];
    lines.push(`      "${key}": {`);
    lines.push(`        "url": ${JSON.stringify(entry.url)},`);
    lines.push(`        "sha256": ${JSON.stringify(entry.sha256)},`);
    lines.push(`        "size": ${entry.size}`);
    lines.push(`      }${index === keys.length - 1 ? "" : ","}`);
  }
  lines.push("    }");
  return lines.join("\n");
}

async function stampManifest(binaries) {
  const text = await readFile(manifestPath, "utf8");
  const property = formatBinariesProperty(binaries);
  const existing = /\n {4}"binaries": \{[\s\S]*?\n {4}\}/;
  let updated;
  if (existing.test(text)) {
    updated = text.replace(existing, `\n${property}`);
  } else {
    const anchor = /\n {4}"documents": \["\*"\]/;
    if (!anchor.test(text)) throw new Error(`${manifestPath} has no main.documents field to anchor main.binaries`);
    updated = text.replace(anchor, (match) => `${match},\n${property}`);
  }
  JSON.parse(updated);
  if (updated === text) {
    console.log(`  manifest ${manifestPath} main.binaries up to date`);
    return;
  }
  await writeFile(manifestPath, updated, "utf8");
  console.log(`  manifest ${manifestPath} main.binaries updated`);
}

const hostKey = hostTargetKey();
const selected = compileAll ? TARGETS : TARGETS.filter((target) => target.key === hostKey);

if (selected.length === 0) {
  console.error(`Unsupported host platform/architecture for Winc plugin build: ${process.platform}/${process.arch}`);
  process.exit(1);
}

const stagingDir = await mkdtemp(join(tmpdir(), "pi-x-ide-winc-build-"));
try {
  await mkdir(outDir, { recursive: true });
  await rm(binariesDir, { recursive: true, force: true });
  await mkdir(binariesDir, { recursive: true });

  const built = [];
  for (const target of selected) {
    console.log(`Building ${target.key} (${target.bun})...`);
    const binaryPath = await compileBinary(target, stagingDir);
    built.push({ target, binaryPath });
  }

  const binaries = {};
  for (const { target, binaryPath } of built) {
    binaries[target.key] = await writeBinaryArchive(target, binaryPath);
  }

  if (compileAll) await stampManifest(binaries);

  for (const { target, binaryPath } of built) {
    if (target.key === hostKey) await stageHostBinary(target, binaryPath);
    await writePluginZip(target, binaryPath);
  }
} finally {
  await rm(stagingDir, { recursive: true, force: true });
}
