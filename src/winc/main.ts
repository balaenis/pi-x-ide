// ABOUTME: Executable entry point for the Winc code plugin process.
// ABOUTME: Starts the stdio-to-WebSocket bridge and reports startup failures on stderr.
import { startWincPlugin } from "./plugin.js";

startWincPlugin().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`pi-x-ide winc: ${message}\n`);
  process.exitCode = 1;
});
