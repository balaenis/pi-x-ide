// ABOUTME: Builds the Winc code plugin bundle from src/winc/main.ts into ide-plugins/winc/main.cjs.
// ABOUTME: Emits one dependency-free Node script that Winc launches with `node ${plugin:dir}/main.cjs`.
import { chmod, mkdir } from "node:fs/promises";
import * as esbuild from "esbuild";

const production = process.argv.includes("--production");
const outfile = "ide-plugins/winc/main.cjs";

await mkdir("ide-plugins/winc", { recursive: true });

await esbuild.build({
  entryPoints: ["src/winc/main.ts"],
  banner: {
    js: "// ABOUTME: Bundles the Winc code plugin runtime (generated from src/winc/main.ts).\n// ABOUTME: Do not edit by hand; rebuild with `mise run package:winc-plugin`.",
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  outfile,
  sourcemap: !production,
  minify: production,
  sourcesContent: false,
});

await chmod(outfile, 0o755).catch(() => undefined);
