// Entrypoint for the signed NSH Desktop update feed generator and R2 publisher CLI.
// The library exports stay available from this module for existing imports and tests.
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { main } from "./publish-nsh-update-cli.ts";

export * from "./publish-nsh-update-lib.ts";

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
