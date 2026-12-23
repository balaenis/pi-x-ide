// ABOUTME: Stages the public package and verifies the packed Pi entry plus every lazy chunk.
// ABOUTME: Uses npm pack --json and Pi's extension loader against the extracted tarball.
import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "../../..");
const STAGING_ROOT = join(REPO_ROOT, "packages/pi/dist/npm");
const STAGE_SCRIPT = join(SCRIPT_DIR, "stage.mjs");

const REQUIRED_PACKED_PATHS = [
  "package/package.json",
  "package/README.md",
  "package/README.zh-CN.md",
  "package/LICENSE",
  "package/CHANGELOG.md",
  "package/RELEASE.md",
  "package/CONTRIBUTING.md",
  "package/CONTRIBUTING.zh-CN.md",
  "package/config.example.json",
  "package/schemas/config.json",
  "package/docs/specs/ide-protocol.md",
  "package/dist/src/pi/index.js",
  "package/dist/src/shared/protocol.js",
  "package/dist/src/core/connection.js",
];

async function main() {
  const tempRoot = await mkdtemp(join(tmpdir(), "pi-x-ide-pack-smoke-"));
  try {
    await runCommand(process.execPath, [STAGE_SCRIPT], REPO_ROOT);
    const pack = await runPack(tempRoot);
    const extractDir = join(tempRoot, "extract");
    await mkdir(extractDir, { recursive: true });
    await extractTarball(pack.tarball, extractDir);

    const packageRoot = join(extractDir, "package");
    const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
    const root = JSON.parse(await readFile(join(REPO_ROOT, "package.json"), "utf8"));
    assertManifest(manifest, root.version);
    await assertPackedFiles(packageRoot);

    const entry = join(packageRoot, "dist/src/pi/index.js");
    const entrySource = await readFile(entry, "utf8");
    const chunkRefs = collectChunkRefs(entrySource);
    const chunksDir = join(packageRoot, "dist/src/pi/chunks");
    const allJsFiles = [entry];
    const names = await readdir(chunksDir);
    for (const name of names) {
      if (name.endsWith(".js")) allJsFiles.push(join(chunksDir, name));
    }
    if (chunkRefs.size === 0) {
      throw new Error("Packed entry has no lazy chunk references");
    }

    for (const file of allJsFiles) {
      const source = await readFile(file, "utf8");
      for (const ref of collectChunkRefs(source)) chunkRefs.add(ref);
    }
    for (const ref of chunkRefs) {
      const absolute = resolve(dirname(entry), ref);
      await access(absolute);
      await import(pathToFileURL(absolute).href);
    }

    const packageMain = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
    const loaderPath = join(dirname(packageMain), "core/extensions/loader.js");
    const { loadExtensions } = await import(pathToFileURL(loaderPath).href);
    const result = await loadExtensions([entry], packageRoot);
    if (result.errors.length > 0) {
      const details = result.errors.map((item) => `${item.path}: ${item.error}`).join("; ");
      throw new Error(`Packed entry failed to load via Pi loader: ${details}`);
    }
    if (result.extensions?.[0]?.commands?.has("ide") !== true) {
      throw new Error("Packed entry did not register /ide");
    }

    console.log(
      `Packed Pi entry smoke passed (${chunkRefs.size} chunk(s), entry=${relative(packageRoot, entry)}, files=${pack.fileCount})`,
    );
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

function assertManifest(manifest, rootVersion) {
  if (manifest.name !== "pi-x-ide") throw new Error(`Packed name is ${manifest.name}, expected pi-x-ide`);
  if (manifest.version !== rootVersion) {
    throw new Error(`Packed version ${manifest.version} does not match root version ${rootVersion}`);
  }
  if (manifest.main !== "./dist/src/pi/index.js") throw new Error(`Packed main is ${manifest.main}`);
  if (!manifest.pi?.extensions?.includes("./dist/src/pi/index.js")) {
    throw new Error("Packed manifest is missing pi.extensions entry");
  }
  if (manifest.private === true || manifest.scripts || manifest.workspaces || manifest.devDependencies) {
    throw new Error("Packed manifest contains private or development fields");
  }
  const specs = { ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies };
  for (const [name, spec] of Object.entries(specs)) {
    if (typeof spec === "string" && spec.startsWith("workspace:")) {
      throw new Error(`Packed manifest has unresolved workspace dependency ${name}`);
    }
    if (name.includes("roam")) throw new Error(`Packed manifest depends on ${name}`);
  }
}

async function assertPackedFiles(packageRoot) {
  for (const required of REQUIRED_PACKED_PATHS) {
    await access(join(packageRoot, "..", required)).catch(() => {
      throw new Error(`Packed package is missing ${required}`);
    });
  }
  const files = await walk(packageRoot);
  for (const file of files) {
    const rel = relative(packageRoot, file).replaceAll("\\", "/");
    const parts = rel.split("/");
    if (
      rel.endsWith(".ts") ||
      rel.endsWith(".map") ||
      rel.includes("metafile") ||
      parts.includes("pi-roam") ||
      parts.includes("node_modules") ||
      rel.startsWith(".env")
    ) {
      throw new Error(`Packed package contains development artifact ${rel}`);
    }
  }
}

function collectChunkRefs(source) {
  const refs = new Set();
  const patterns = [
    /(?:import|export)[^'";]*["'](\.?\.?\/chunks\/[^"']+\.js)["']/g,
    /import\(\s*["'](\.?\.?\/chunks\/[^"']+\.js)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(source)) !== null) refs.add(match[1]);
  }
  return refs;
}

async function runPack(tempRoot) {
  const { stdout } = await runCommand(
    "npm",
    ["pack", "--json", "--ignore-scripts", "--pack-destination", tempRoot],
    STAGING_ROOT,
  );
  const parsed = JSON.parse(stdout);
  const pack = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!pack?.filename) throw new Error("npm pack --json did not return a filename");
  const files = await readdir(tempRoot);
  const tarballName = files.find((name) => name.endsWith(".tgz"));
  if (!tarballName) throw new Error(`npm pack did not produce a tarball in ${tempRoot}`);
  return { tarball: join(tempRoot, tarballName), fileCount: pack.files?.length ?? pack.entryCount ?? 0 };
}

async function extractTarball(tarball, extractDir) {
  const args =
    process.platform === "win32"
      ? ["--force-local", "-xzf", tarball, "-C", extractDir]
      : ["-xzf", tarball, "-C", extractDir];
  await runCommand("tar", args, REPO_ROOT);
}

async function walk(root) {
  const hits = [];
  async function visit(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await visit(full);
      else hits.push(full);
    }
  }
  await visit(root);
  return hits;
}

function runCommand(command, args, cwd) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", rejectPromise);
    child.on("close", (code) => {
      if (code === 0) resolvePromise({ stdout, stderr });
      else rejectPromise(new Error(`${command} ${args.join(" ")} failed (${code}): ${stderr.trim() || stdout.trim()}`));
    });
  });
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
