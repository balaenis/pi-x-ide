// Release isolation is not accepted from the config file's exclude list.
// The local planner must show that a Roam-only change opens no root release.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

void it("reports that local release planning is unavailable", async () => {
	const script = fileURLToPath(new URL("../../../scripts/check-release-scope.mjs", import.meta.url));
	await assert.rejects(
		execFileAsync(process.execPath, [script], { windowsHide: true }),
		(error: { code?: number; stderr?: string }) => {
			assert.equal(error.code, 2);
			assert.match(error.stderr ?? "", /blocked: release-please is not installed/);
			return true;
		},
	);
});
