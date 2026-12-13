export {
  listTerminals,
  readCallerPanes,
  type CallerPane,
  readTerminalPreviews,
  readTerminalTail,
  readFinishedTerminalScreen,
  rerunTerminal,
  TerminalStreamLost,
  TerminalUnavailable,
} from "./infrastructure/core-directory.ts";
export {
  TerminalControl,
  type TerminalControlOptions,
  type TerminalTarget,
} from "./application/terminal-control.ts";
export {
  HandoffTracker,
  type HandoffTrackerOptions,
  type InboxProjectionSource,
  type ResolveHandoffTitle,
} from "./application/handoff-tracker.ts";
export { AgentProjection } from "./infrastructure/agent-projection.ts";
export {
  markAgentSeen,
  readInbox,
  type InboxProjectionOrigin,
  type ProjectedInbox,
} from "./infrastructure/core-inbox.ts";
export {
  previewRequest,
  QUICK_REPLY_TAIL_LINES,
  replyToRequest,
  type QuickReplyContext,
} from "./application/quick-reply.ts";
export {
  mergeProgramTables,
  programResolver,
  type ProgramResolver,
  type ProgramTable,
} from "./programs.ts";
export { HERDR_PROGRAMS } from "./herdr-programs.ts";
export { loadProgramResolver } from "./infrastructure/program-table.ts";
export {
  ScratchTerminals,
  type ResolvedScratchRoot,
  type ScratchRootResolver,
  type ScratchTerminalsOptions,
} from "./infrastructure/scratch.ts";

export type { TerminalStreamEvent } from "./application/terminal-streams.ts";
