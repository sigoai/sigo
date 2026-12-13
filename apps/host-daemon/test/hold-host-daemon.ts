// Secondary Host daemon process for tests: starts with host="cli" on the given state directory, prints the outcome, and stays running until killed.
import { join } from "node:path";

import { startHostDaemon } from "../src/daemon.ts";

const stateDirectory = process.argv[2];
if (!stateDirectory) throw new Error("Usage: hold-host-daemon.ts <state directory>");
const result = await startHostDaemon({
  host: "cli",
  stateDirectory,
  coreSockets: [join(stateDirectory, "missing-core.sock")],
  port: 0,
});
console.log(result.kind);
