// ABOUTME: Verifies the Winc plugin manifest declares standalone native executables and installable package metadata.
// ABOUTME: Guards against regressions back to a Node.js-only runtime.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

interface WincManifest {
  permissions: Array<string | { kind: string; command?: string }>;
  requires?: unknown;
  main: {
    command: string | Record<string, string>;
    documents?: string[];
    binaries?: Record<string, unknown>;
  };
}

function readJson<T>(path: string): Promise<T> {
  return readFile(path, "utf8").then((text) => JSON.parse(text) as T);
}

void test("winc plugin manifest runs a bundled executable without Node.js", async () => {
  const manifest = await readJson<WincManifest>("ide-plugins/winc/plugin.json");
  const english = await readJson<Record<string, string>>("ide-plugins/winc/locales/en-US.json");
  const chinese = await readJson<Record<string, string>>("ide-plugins/winc/locales/zh-CN.json");

  assert.equal(manifest.requires, undefined);
  assert.deepEqual(manifest.main.command, {
    macos: "${plugin:dir}/.winc-bin/pi-x-ide-winc",
    linux: "${plugin:dir}/.winc-bin/pi-x-ide-winc",
    windows: "${plugin:dir}/.winc-bin/pi-x-ide-winc.exe",
  });
  assert.deepEqual(manifest.main.documents, ["*"]);

  const commands = manifest.permissions.filter(
    (permission): permission is { kind: string; command: string } =>
      typeof permission === "object" && permission.kind === "process" && typeof permission.command === "string",
  );
  assert.deepEqual(
    commands.map((permission) => permission.command).sort(),
    ["${plugin:dir}/.winc-bin/pi-x-ide-winc", "${plugin:dir}/.winc-bin/pi-x-ide-winc.exe"].sort(),
  );
  assert.ok(manifest.permissions.includes("file"));
  const serialized = JSON.stringify(manifest.permissions);
  assert.equal(serialized.includes("node"), false);

  assert.deepEqual(Object.keys(english).sort(), Object.keys(chinese).sort());
  assert.equal(
    Object.keys(english).some((key) => key.includes("node")),
    false,
  );
});
