// ABOUTME: Verifies the Winc plugin manifest declares standalone native executables and installable package metadata.
// ABOUTME: Guards against regressions back to a Node.js-only runtime.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

interface WincBinary {
  url: string;
  sha256: string;
  size: number;
}

interface WincManifest {
  permissions: Array<string | { kind: string; command?: string }>;
  requires?: unknown;
  main: {
    command: string | Record<string, string>;
    documents?: string[];
    binaries?: Record<string, WincBinary>;
  };
}

function readJson<T>(path: string): Promise<T> {
  return readFile(path, "utf8").then((text) => JSON.parse(text) as T);
}

void test("winc plugin manifest runs a bundled executable without Node.js", async () => {
  const manifest = await readJson<WincManifest>("plugins/winc/plugin.json");
  const english = await readJson<Record<string, string>>("plugins/winc/locales/en-US.json");
  const chinese = await readJson<Record<string, string>>("plugins/winc/locales/zh-CN.json");

  assert.equal(manifest.requires, undefined);
  assert.deepEqual(manifest.main.command, {
    macos: "${plugin:dir}/.winc-bin/pi-x-ide-winc",
    linux: "${plugin:dir}/.winc-bin/pi-x-ide-winc",
    windows: "${plugin:dir}/.winc-bin/pi-x-ide-winc.exe",
  });
  assert.deepEqual(manifest.main.documents, ["*"]);

  const targets = ["macos-arm64", "macos-x64", "linux-arm64", "linux-x64", "windows-arm64", "windows-x64"];
  const binaries = manifest.main.binaries;
  if (!binaries) throw new Error("plugins/winc/plugin.json has no main.binaries");
  assert.deepEqual(Object.keys(binaries).sort(), [...targets].sort());
  for (const target of targets) {
    const entry: WincBinary | undefined = binaries[target];
    if (!entry) throw new Error(`plugins/winc/plugin.json has no ${target} binary`);
    assert.match(entry.sha256, /^[0-9a-f]{64}$/);
    assert.ok(entry.size > 20_000_000 && entry.size <= 256 * 1024 * 1024);
    const expectedUrl: string = `https://github.com/balaenis/pi-x-ide/releases/download/winc-binaries/pi-x-ide-winc-${target}-${entry.sha256.slice(0, 16)}.zip`;
    assert.equal(entry.url, expectedUrl);
  }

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
