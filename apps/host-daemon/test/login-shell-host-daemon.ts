// Host daemon process for host runtime discovery tests: started with whatever environment the test gives it
// (a bare GUI-app PATH), using production discovery and coding plan ports. Prints the local launch URL.
// With a core socket it uses that core, and runs the Chat bridge from source as `main.ts chat`.
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { startHostDaemon } from "../src/daemon.ts";

const [stateDirectory, webAssets, coreSocket] = process.argv.slice(2);
if (!stateDirectory || !webAssets) {
  throw new Error("Usage: login-shell-host-daemon.ts <state directory> <web assets> [core socket]");
}
const result = await startHostDaemon({
  host: "cli",
  stateDirectory,
  coreSockets: [coreSocket ?? join(stateDirectory, "missing-core.sock")],
  ...(coreSocket && {
    chatBridgeCommand: [
      process.execPath,
      "--conditions=@sigo/source",
      fileURLToPath(new URL("../../cli/src/main.ts", import.meta.url)),
      "chat",
    ],
  }),
  port: 0,
  webAssets,
});
if (result.kind !== "started") throw new Error(`Host daemon did not start: ${result.kind}`);
console.log(`launch ${result.hostDaemon.localWorkbenchUrl().href}`);
