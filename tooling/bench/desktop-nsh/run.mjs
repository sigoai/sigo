#!/usr/bin/env node
// Executable entrypoint for the Sigo NSH Desktop performance gate harness (ADR-0087 / SIGO-1058).
// Delegates to strict TypeScript implementation in `./lib/cli.ts` via Node native type stripping.
import { runCli } from "./lib/cli.ts";

try {
  process.exitCode = await runCli(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
