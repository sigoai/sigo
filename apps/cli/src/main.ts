#!/usr/bin/env node
import { fileURLToPath } from "node:url";

import { runCli } from "./app.ts";

process.exitCode = await runCli(process.argv.slice(2), {
  chatCommand: [process.execPath, ...process.execArgv, fileURLToPath(import.meta.url), "chat"],
});
