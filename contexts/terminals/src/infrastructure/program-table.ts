import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { HERDR_PROGRAMS } from "../herdr-programs.ts";
import { mergeProgramTables, programResolver, type ProgramResolver } from "../programs.ts";

/** herdr-app home directory (matches herdr-app `mods::app_dir`): `HERDR_APP_HOME`, otherwise `$XDG_CONFIG_HOME/herdr-app`. */
function herdrAppHome(env: NodeJS.ProcessEnv): string {
  if (env.HERDR_APP_HOME) return env.HERDR_APP_HOME;
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "herdr-app");
}

/**
 * Overlay the user's `programs.json` in the herdr-app home directory onto the built-in program table so displayed names match herdr-app.
 * Uses only the built-in table if the user file is missing, unreadable, or invalid JSON.
 */
export async function loadProgramResolver(
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProgramResolver> {
  let mine: unknown;
  try {
    mine = JSON.parse(await readFile(join(herdrAppHome(env), "programs.json"), "utf8"));
  } catch {
    // Missing or unreadable user table: herdr-app likewise falls back to the built-in table.
    mine = undefined;
  }
  return programResolver(mergeProgramTables(HERDR_PROGRAMS, mine));
}
