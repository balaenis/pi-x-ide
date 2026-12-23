// Checks whether a Roam-only change would open a CLI release.
// The local release-please manifest planner is not installed in this repo.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

try {
	require.resolve("release-please");
} catch {
	console.error(
		"blocked: release-please is not installed, so local manifest planning cannot prove release isolation.",
	);
	process.exit(2);
}

console.error("blocked: the release-please planner resolved, but the fixture cases are not wired yet.");
process.exit(2);
