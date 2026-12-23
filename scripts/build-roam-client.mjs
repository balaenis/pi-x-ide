// ABOUTME: Bundles the shared IDE client into the Pi Roam plugin folder.
// ABOUTME: The bundle and its declarations stay inside that folder so the plugin loader never resolves the CLI tree.
import * as esbuild from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const OUT_DIR = join(REPO_ROOT, "packages/pi-roam/generated");
const BUNDLE = join(OUT_DIR, "client.mjs");

const nodeCreateRequireBanner = [
  'import { createRequire as __piCreateRequire } from "node:module";',
  "const require = __piCreateRequire(`${process.cwd()}/package.json`);",
].join("");

await mkdir(OUT_DIR, { recursive: true });

const bundle = {
  absWorkingDir: REPO_ROOT,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node26",
  banner: { js: nodeCreateRequireBanner },
  packages: "bundle",
  minify: false,
  sourcemap: false,
  logLevel: "info",
};

await esbuild.build({
  ...bundle,
  entryPoints: [join(REPO_ROOT, "src/core/index.ts")],
  outfile: BUNDLE,
});

await esbuild.build({
  ...bundle,
  entryPoints: [join(REPO_ROOT, "src/shared/ide-server.ts")],
  outfile: join(OUT_DIR, "ide-server.mjs"),
});

await run("bun", ["x", "tsgo", "-p", "tsconfig.roam-client.json"]);

await writeFile(
  join(OUT_DIR, "client.d.mts"),
  'export * from "./decls/core/index.js";\n',
);
await writeFile(
  join(OUT_DIR, "ide-server.d.mts"),
  'export { IdeWebSocketServer } from "./decls/shared/ide-server.js";\n',
);

function run(command, args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { cwd: REPO_ROOT, stdio: "inherit" });
    child.on("error", rejectPromise);
    child.on("close", (code) => {
      if (code === 0) resolvePromise(undefined);
      else rejectPromise(new Error(`${command} ${args.join(" ")} failed (${code})`));
    });
  });
}
