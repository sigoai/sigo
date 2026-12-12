#!/usr/bin/env node
import { fileURLToPath } from "node:url";

import { runCompletion } from "./completion.ts";

const args = process.argv.slice(2);
if (args[0] === "__complete") await runCompletion(args.slice(1));
else {
  const { runCli } = await import("./app.ts");
  process.exitCode = await runCli(args, {
    chatCommand: [process.execPath, ...process.execArgv, fileURLToPath(import.meta.url), "chat"],
  });
}
