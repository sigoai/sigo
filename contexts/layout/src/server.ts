// Non-rendering layout service for the Host daemon: read and edit the shared document
// (server/layout-document.ts, server/intent-application.ts), launch a Terminal and place it
// (server/create-terminal.ts, server/terminal-launch.ts), and follow closes and re-runs
// (server/terminal-replacement.ts).

export {
  editLayout,
  readLayout,
  type CoreDocuments,
  type EditResult,
} from "./server/layout-document.ts";
export { createTerminal } from "./server/create-terminal.ts";
export {
  HERDR_SPACE_LABEL,
  HERDR_TAB_LABEL,
  TERMINAL_NAME_LABEL,
  targetLoginArgv,
  terminalArgv,
  type AgentLaunch,
  type TerminalLauncher,
  type WorktreeRejection,
} from "./server/terminal-launch.ts";
export {
  closingTerminals,
  layoutShowsTerminal,
  replaceTerminal,
} from "./server/terminal-replacement.ts";
