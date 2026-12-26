// ABOUTME: Loads the CLI workspace bundle through Pi's real extension loader.
// ABOUTME: Proves /ide is registered and every lazy chunk in that bundle resolves.
import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));

async function repositoryRoot(start: string): Promise<string> {
  let dir = start;
  for (;;) {
    try {
      const manifest = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { workspaces?: unknown };
      if (Array.isArray(manifest.workspaces)) return dir;
    } catch {
      // This directory is not the repository root.
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error("repository root not found");
    dir = parent;
  }
}

function collectChunkRefs(source: string): Set<string> {
  const refs = new Set<string>();
  const patterns = [
    /(?:import|export)[^'";]*["'](\.?\.?\/chunks\/[^"']+\.js)["']/g,
    /import\(\s*["'](\.?\.?\/chunks\/[^"']+\.js)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const ref = match[1];
      if (ref !== undefined) refs.add(ref);
    }
  }
  return refs;
}

void test("workspace bundle registers /ide and loads its lazy chunks", async () => {
  const root = await repositoryRoot(TEST_DIR);
  const packageRoot = join(root, "packages/pi");
  const entry = join(packageRoot, "dist/src/pi/index.js");
  await access(entry);

  const chunkRefs = collectChunkRefs(await readFile(entry, "utf8"));
  const chunksDir = join(dirname(entry), "chunks");
  for (const name of await readdir(chunksDir)) {
    if (!name.endsWith(".js")) continue;
    const source = await readFile(join(chunksDir, name), "utf8");
    for (const ref of collectChunkRefs(source)) chunkRefs.add(ref);
  }
  for (const ref of chunkRefs) {
    const absolute = resolve(dirname(entry), ref);
    await access(absolute);
    await import(pathToFileURL(absolute).href);
  }

  const packageMain = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
  const loaderPath = join(dirname(packageMain), "core/extensions/loader.js");
  const { loadExtensions } = (await import(pathToFileURL(loaderPath).href)) as {
    loadExtensions: (
      paths: string[],
      cwd: string,
    ) => Promise<{ extensions: Array<{ commands: Map<string, unknown> }>; errors: Array<{ error: string }> }>;
  };
  const result = await loadExtensions([entry], packageRoot);
  assert.deepEqual(
    result.errors.map((item) => item.error),
    [],
  );
  assert.equal(result.extensions[0]?.commands.has("ide"), true);
});
