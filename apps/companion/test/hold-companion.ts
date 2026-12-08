// Secondary Companion process for tests: starts with host="cli" on the given state directory, prints the outcome, and stays running until killed.
import { join } from "node:path";

import { startCompanion } from "../src/daemon.ts";

const stateDirectory = process.argv[2];
if (!stateDirectory) throw new Error("Usage: hold-companion.ts <state directory>");
const result = await startCompanion({
  host: "cli",
  stateDirectory,
  coreSockets: [join(stateDirectory, "missing-core.sock")],
  port: 0,
});
console.log(result.kind);
