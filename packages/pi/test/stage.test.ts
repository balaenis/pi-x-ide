// ABOUTME: Checks public manifest derivation and the legacy import rewrite used for staging.
// ABOUTME: Rejects workspace and Roam dependencies before any package is packed.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const STAGE_SCRIPT = join(TEST_DIR, "../../../../packages/pi/scripts/stage.mjs");

interface StageModule {
  rewriteCliSource: (source: string, filePath: string) => string;
  createPublicManifest: (
    rootManifest: Record<string, unknown>,
    cliManifest: Record<string, unknown>,
  ) => {
    name: string;
    version: string;
    main: string;
    dependencies: Record<string, string>;
    pi: { extensions: string[] };
  };
}

async function loadStage(): Promise<StageModule> {
  return (await import(pathToFileURL(STAGE_SCRIPT).href)) as StageModule;
}

const root = {
  version: "1.21.0",
  description: "Pi extension package for IDE selection context integration.",
  license: "Apache-2.0",
  engines: { node: ">=26" },
};

void test("rewriteCliSource points shared and core imports at the legacy layout", async () => {
  const { rewriteCliSource } = await loadStage();
  const rewritten = rewriteCliSource(
    'import { discoverIdeCandidates } from "../../../src/core/discovery.js";\nexport type { LockFileCandidate } from "../../../src/shared/protocol.js";\n',
    "packages/pi/src/runtime-services.ts",
  );
  assert.equal(
    rewritten,
    'import { discoverIdeCandidates } from "../core/discovery.js";\nexport type { LockFileCandidate } from "../shared/protocol.js";\n',
  );
});

void test("createPublicManifest keeps the public npm identity and root version", async () => {
  const { createPublicManifest } = await loadStage();
  const manifest = createPublicManifest(root, {
    version: "1.21.0",
    dependencies: { effect: "^3.22.0", ws: "^8.21.0" },
    peerDependencies: { "@earendil-works/pi-coding-agent": "*" },
  });
  assert.equal(manifest.name, "pi-x-ide");
  assert.equal(manifest.version, "1.21.0");
  assert.equal(manifest.main, "./dist/src/pi/index.js");
  assert.deepEqual(manifest.pi.extensions, ["./dist/src/pi/index.js"]);
  assert.equal(manifest.dependencies.effect, "^3.22.0");
});

void test("createPublicManifest uses the root version when the private workspace differs", async () => {
  const { createPublicManifest } = await loadStage();
  const manifest = createPublicManifest(
    { ...root, version: "3.4.5" },
    { version: "0.0.1", dependencies: { effect: "^3.22.0" }, peerDependencies: {} },
  );
  assert.equal(manifest.version, "3.4.5");
  assert.equal(manifest.name, "pi-x-ide");
});

void test("createPublicManifest rejects workspace and Roam dependencies", async () => {
  const { createPublicManifest } = await loadStage();
  assert.throws(
    () => createPublicManifest(root, { version: "1.21.0", dependencies: { effect: "workspace:*" } }),
    /Unresolved workspace dependency dependencies\.effect/,
  );
  assert.throws(
    () => createPublicManifest(root, { version: "1.21.0", dependencies: { "pi-x-ide-roam": "0.1.0" } }),
    /must not depend on Roam package/,
  );
});
