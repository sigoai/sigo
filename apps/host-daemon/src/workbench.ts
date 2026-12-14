// Workbench API (terminal directory, layout, new terminal, rerun, Inbox stream, and marks; terminal screen and input
// travel over the data channel per ADR-0028): input is a request with a parsed path, output is a Web `Response`
// with `ReadableStream` for streaming replies. Host daemon's HTTP server writes it back to Node responses, and the
// Desktop main process returns it directly inside the custom protocol handler without going through the local listener (ADR-0011).
//
// Routes are split by responsibility: `workbench-api.ts` (router), `workbench-terminals.ts`, `workbench-layout.ts`,
// `workbench-layout-watch.ts`, `workbench-worktrees.ts`, `workbench-scratch.ts`, `workbench-agent-availability.ts`,
// and `workbench-inbox.ts`; shared HTTP helpers live in `workbench-http.ts` and contracts in `workbench-contract.ts`.

export {
  MAX_WORKBENCH_BODY_BYTES,
  parseWorkbenchJson,
  type LocalHostRuntimes,
  type RepositoryProjectionService,
  type WorkbenchOptions,
  type WorkbenchRepositories,
  type WorkbenchRequest,
  type WorkbenchTarget,
} from "./workbench-contract.ts";

export type { WorkbenchAccess } from "./workbench-contract.ts";
export { handleWorkbenchApi } from "./workbench-api.ts";
export { coreTerminalLauncher } from "./workbench-terminal-launcher.ts";
export { projectSpaceRepositories } from "./workbench-repositories.ts";
export { streamInbox } from "./workbench-inbox.ts";
export { TerminalReruns } from "./terminal-rerun.ts";
