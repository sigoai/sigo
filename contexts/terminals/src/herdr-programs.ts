import { HERDR_PROGRAM_AGENTS } from "./herdr-programs-agents.ts";
import { HERDR_PROGRAM_DEVTOOLS } from "./herdr-programs-devtools.ts";
import { HERDR_PROGRAM_EDITORS } from "./herdr-programs-editors.ts";
import { HERDR_PROGRAM_LANGUAGES } from "./herdr-programs-languages.ts";
import { HERDR_PROGRAM_INTERPRETERS, HERDR_PROGRAM_SHELLS } from "./herdr-programs-shells.ts";
import { HERDR_PROGRAM_TOOLS } from "./herdr-programs-tools.ts";
import type { ProgramTable } from "./programs.ts";

/**
 * Subset of herdr-app's built-in program table (`defaults/programs.json`) used for program identification:
 * shells, interpreters, and each program's display name and aliases (`match`). Copied verbatim and not edited here; regenerate from the same herdr-app file on upgrade.
 * Source: https://github.com/herdrdev/herdr-app/blob/be056017fb72d48012b5c2074abab6e370cf9686/defaults/programs.json
 */
export const HERDR_PROGRAMS: ProgramTable = {
  shells: HERDR_PROGRAM_SHELLS,
  interpreters: HERDR_PROGRAM_INTERPRETERS,
  programs: {
    ...HERDR_PROGRAM_AGENTS,
    ...HERDR_PROGRAM_EDITORS,
    ...HERDR_PROGRAM_TOOLS,
    ...HERDR_PROGRAM_LANGUAGES,
    ...HERDR_PROGRAM_DEVTOOLS,
  },
};
