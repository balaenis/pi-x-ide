// ABOUTME: Builds the public pi-x-ide package in packages/pi/dist/npm.
// ABOUTME: Rewrites CLI imports into the legacy dist/src layout and rejects workspace or Roam leakage.
import { spawn } from "node:child_process";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(SCRIPT_DIR, "..");
const REPO_ROOT = resolve(PACKAGE_ROOT, "../..");
const PUBLISH_SRC = join(PACKAGE_ROOT, "dist/publish-src/src");
const STAGING_ROOT = join(PACKAGE_ROOT, "dist/npm");

const PUBLIC_FILES = [
  "dist/src",
  "schemas",
  "docs/tutorials",
  "docs/how-to",
  "docs/reference",
  "docs/explanation",
  "docs/zh-CN",
  "docs/specs/ide-protocol.md",
  "config.example.json",
  "CONTRIBUTING.md",
  "CONTRIBUTING.zh-CN.md",
  "CHANGELOG.md",
  "RELEASE.md",
];

const PUBLIC_ASSETS = [
  "README.md",
  "README.zh-CN.md",
  "LICENSE",
  "CHANGELOG.md",
  "RELEASE.md",
  "CONTRIBUTING.md",
  "CONTRIBUTING.zh-CN.md",
  "config.example.json",
  "schemas",
  "docs/tutorials",
  "docs/how-to",
  "docs/reference",
  "docs/explanation",
  "docs/zh-CN",
  "docs/specs/ide-protocol.md",
];

const PI_METADATA = {
  image: "https://fastly.jsdelivr.net/gh/balaenis/pi-x-ide@main/assets/icons/pi-x-ide.png",
  extensions: ["./dist/src/pi/index.js"],
};

const PUBLIC_KEYWORDS = [
  "pi-package",
  "pi",
  "ide",
  "vscode",
  "zed",
  "neovim",
  "nvim",
  "jetbrains",
  "intellij",
  "idea",
];

export function rewriteCliSource(source, filePath) {
  const rewritten = source.replaceAll(/(["'])(?:\.\.\/){3}src\/(shared|core)\//g, "$1../$2/");
  if (rewritten.includes("../../../src/") || rewritten.includes("packages/pi-roam") || rewritten.includes("workspace:")) {
    throw new Error(`CLI publish source still points outside the legacy tree: ${filePath}`);
  }
  return rewritten;
}

export function createPublicManifest(rootManifest, cliManifest) {
  if (rootManifest.version !== cliManifest.version) {
    throw new Error(
      `CLI workspace version ${cliManifest.version} does not match root version ${rootManifest.version}`,
    );
  }
  const dependencies = { ...(cliManifest.dependencies ?? {}) };
  const peerDependencies = { ...(cliManifest.peerDependencies ?? {}) };
  rejectWorkspaceSpecs("dependencies", dependencies);
  rejectWorkspaceSpecs("peerDependencies", peerDependencies);
  for (const name of [...Object.keys(dependencies), ...Object.keys(peerDependencies)]) {
    if (name.includes("pi-roam") || name.includes("pi-x-ide-roam")) {
      throw new Error(`Public manifest must not depend on Roam package ${name}`);
    }
  }
  return {
    name: "pi-x-ide",
    version: rootManifest.version,
    description: rootManifest.description,
    files: PUBLIC_FILES,
    keywords: PUBLIC_KEYWORDS,
    license: rootManifest.license,
    repository: rootManifest.repository,
    bugs: rootManifest.bugs,
    homepage: rootManifest.homepage,
    engines: rootManifest.engines,
    type: "module",
    main: "./dist/src/pi/index.js",
    dependencies,
    peerDependencies,
    pi: PI_METADATA,
  };
}

function rejectWorkspaceSpecs(field, specs) {
  for (const [name, spec] of Object.entries(specs)) {
    if (typeof spec === "string" && spec.startsWith("workspace:")) {
      throw new Error(`Unresolved workspace dependency ${field}.${name}`);
    }
  }
}

async function main() {
  const rootManifest = JSON.parse(await readFile(join(REPO_ROOT, "package.json"), "utf8"));
  const cliManifest = JSON.parse(await readFile(join(PACKAGE_ROOT, "package.json"), "utf8"));
  const manifest = createPublicManifest(rootManifest, cliManifest);

  await rm(join(PACKAGE_ROOT, "dist/publish-src"), { recursive: true, force: true });
  await rm(STAGING_ROOT, { recursive: true, force: true });
  await mkdir(join(PUBLISH_SRC, "pi"), { recursive: true });
  await cp(join(REPO_ROOT, "src/core"), join(PUBLISH_SRC, "core"), { recursive: true });
  await cp(join(REPO_ROOT, "src/shared"), join(PUBLISH_SRC, "shared"), { recursive: true });
  await rewriteCliTree(join(PACKAGE_ROOT, "src"), join(PUBLISH_SRC, "pi"));

  await runCommand(process.execPath, [join(REPO_ROOT, "node_modules/typescript/lib/tsc.js"), "-p", "tsconfig.publish.json"], PACKAGE_ROOT);
  await runCommand(
    process.execPath,
    [join(PACKAGE_ROOT, "scripts/build-pi-entry.mjs"), "--entry", join(PACKAGE_ROOT, "src/index.ts"), "--out", join(STAGING_ROOT, "dist/src/pi")],
    REPO_ROOT,
  );

  for (const asset of PUBLIC_ASSETS) {
    await cp(join(REPO_ROOT, asset), join(STAGING_ROOT, asset), { recursive: true });
  }
  await writeFile(join(STAGING_ROOT, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await assertStagedModules(STAGING_ROOT);
  console.log(`Staged public package at ${relative(REPO_ROOT, STAGING_ROOT)}`);
}

async function rewriteCliTree(sourceDir, targetDir) {
  const entries = await readdir(sourceDir, { withFileTypes: true });
  await mkdir(targetDir, { recursive: true });
  for (const entry of entries) {
    const sourcePath = join(sourceDir, entry.name);
    const targetPath = join(targetDir, entry.name);
    if (entry.isDirectory()) {
      await rewriteCliTree(sourcePath, targetPath);
      continue;
    }
    if (!entry.name.endsWith(".ts")) {
      await cp(sourcePath, targetPath);
      continue;
    }
    const source = await readFile(sourcePath, "utf8");
    await writeFile(targetPath, rewriteCliSource(source, sourcePath));
  }
}

async function assertStagedModules(stagingRoot) {
  const jsFiles = await collectFiles(join(stagingRoot, "dist"), (name) => name.endsWith(".js"));
  if (jsFiles.length === 0) {
    throw new Error("Staging produced no JavaScript modules");
  }
  const specifier = /(?:import|export)[^"']*?["'](\.\.?\/[^"']+)["']|import\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g;
  for (const file of jsFiles) {
    const source = await readFile(file, "utf8");
    if (source.includes("packages/pi-roam") || source.includes("workspace:")) {
      throw new Error(`Staged module leaks private workspace material: ${relative(stagingRoot, file)}`);
    }
    specifier.lastIndex = 0;
    let match;
    while ((match = specifier.exec(source)) !== null) {
      const spec = match[1] ?? match[2];
      const target = resolve(dirname(file), spec);
      const fromDist = relative(join(stagingRoot, "dist"), target);
      if (fromDist.startsWith("..") || fromDist.includes(`..${sep}`)) {
        throw new Error(`${relative(stagingRoot, file)} imports outside the package: ${spec}`);
      }
      try {
        await readFile(target);
      } catch {
        throw new Error(`${relative(stagingRoot, file)} has a missing relative import: ${spec}`);
      }
    }
  }
  const forbidden = await collectFiles(stagingRoot, (name) => {
    return name.endsWith(".ts") || name.endsWith(".map") || name.includes("metafile") || name.startsWith(".env");
  });
  if (forbidden.length > 0) {
    throw new Error(`Staging contains development files: ${forbidden.map((file) => relative(stagingRoot, file)).join(", ")}`);
  }
}

async function collectFiles(root, predicate) {
  const hits = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "pi-roam") {
          throw new Error(`Staging contains forbidden directory ${relative(root, full)}`);
        }
        await walk(full);
      } else if (predicate(entry.name)) {
        hits.push(full);
      }
    }
  }
  await walk(root);
  return hits;
}

function runCommand(command, args, cwd) {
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
