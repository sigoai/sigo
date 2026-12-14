#!/usr/bin/env node
import { fileURLToPath } from "node:url";

import { cliStateDirectory, runCompletion } from "./completion.ts";
import { INTERNAL_CUTOVER_ARGUMENT, INTERNAL_MIGRATE_ARGUMENT } from "./internal-arguments.ts";

const args = process.argv.slice(2);
if (args[0] === "__complete") await runCompletion(args.slice(1));
else if (args[0] === INTERNAL_MIGRATE_ARGUMENT) {
  const { runInternalMigrationRehearsal } = await import("./runtime-migration-rehearsal.ts");
  runInternalMigrationRehearsal(args.slice(1));
} else if (args[0] === INTERNAL_CUTOVER_ARGUMENT) {
  const { runInternalRuntimeCutover } = await import("./update-command.ts");
  await runInternalRuntimeCutover(args.slice(1), {
    stateDirectory: cliStateDirectory(),
    runtime: {
      chatCommand: [process.execPath, ...process.execArgv, fileURLToPath(import.meta.url), "chat"],
    },
  });
} else {
  const { runCli } = await import("./app.ts");
  process.exitCode = await runCli(args, {
    chatCommand: [process.execPath, ...process.execArgv, fileURLToPath(import.meta.url), "chat"],
  });
}
