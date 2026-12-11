// Companion process for host runtime discovery tests: started with whatever environment the test gives it
// (a bare GUI-app PATH), using production discovery and coding plan ports. Prints the local launch URL.
import { join } from "node:path";

import { startCompanion } from "../src/daemon.ts";

const [stateDirectory, webAssets] = process.argv.slice(2);
if (!stateDirectory || !webAssets) {
  throw new Error("Usage: login-shell-companion.ts <state directory> <web assets>");
}
const result = await startCompanion({
  host: "cli",
  stateDirectory,
  coreSockets: [join(stateDirectory, "missing-core.sock")],
  port: 0,
  webAssets,
});
if (result.kind !== "started") throw new Error(`Companion did not start: ${result.kind}`);
console.log(`launch ${result.companion.localWorkbenchUrl().href}`);
