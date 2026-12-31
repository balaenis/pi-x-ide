// ABOUTME: Compiles the Winc code plugin as standalone binaries and builds installable plugin ZIPs.
// ABOUTME: Default builds the host platform; --target=all builds every supported Winc platform/architecture.
import { spawn } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";

const production = process.argv.includes("--production");
const compileAll = process.argv.includes("--target=all");

const pluginDir = "ide-plugins/winc";
const hostBinDir = join(pluginDir, ".winc-bin");
const outDir = "dist/winc-plugin";
const entryPoint = "src/winc/main.ts";
const binaryName = "pi-x-ide-winc";

const TARGETS = [
  { key: "macos-arm64", bun: "bun-darwin-arm64", ext: "" },
  { key: "macos-x64", bun: "bun-darwin-x64", ext: "" },
  { key: "linux-arm64", bun: "bun-linux-arm64", ext: "" },
  { key: "linux-x64", bun: "bun-linux-x64", ext: "" },
  { key: "windows-arm64", bun: "bun-windows-arm64", ext: ".exe" },
  { key: "windows-x64", bun: "bun-windows-x64", ext: ".exe" },
];

const PLUGIN_FILES = ["plugin.json", "README.md", "locales/en-US.json", "locales/zh-CN.json"];

const FIXED_MTIME = new Date("2020-01-01T00:00:00Z");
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
  const binaryPath = join(stagingDir, `${binaryName}${target.ext}`);
  const args = ["build", "--compile", `--target=${target.bun}`, entryPoint, "--outfile", binaryPath];
  if (production) args.push("--minify");
  await run("bun", args);
  await chmod(binaryPath, 0o755).catch(() => undefined);
  return binaryPath;
}

async function writeZip(target, binaryPath) {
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
  console.log(`  zip ${zipPath} (${(archive.length / (1024 * 1024)).toFixed(1)} MiB)`);
  return zipPath;
}

async function stageHostBinary(target, binaryPath) {
  await mkdir(hostBinDir, { recursive: true });
  const destination = join(hostBinDir, `${binaryName}${target.ext}`);
  await copyFile(binaryPath, destination);
  await chmod(destination, 0o755).catch(() => undefined);
  console.log(`  host binary ${destination}`);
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
  for (const target of selected) {
    console.log(`Building ${target.key} (${target.bun})...`);
    const binaryPath = await compileBinary(target, stagingDir);
    if (target.key === hostKey) await stageHostBinary(target, binaryPath);
    await writeZip(target, binaryPath);
  }
} finally {
  await rm(stagingDir, { recursive: true, force: true });
}
