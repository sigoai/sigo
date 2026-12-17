// Wire contract for Layout: the shared document shape (contract/document.ts), every intent the Host
// daemon applies (contract/intents.ts), the HTTP and stream protocol (contract/protocol.ts), and
// Space naming and Pane-tree queries (contract/spaces.ts).

export {
  closedSpaceSchema,
  layoutBlockContentSchema,
  layoutFileContentSchema,
  layoutVersionSchema,
  versionedLayoutSchema,
  worktreeReceiptSchema,
  type LayoutBlockContent,
  type LayoutFileContent,
  type LayoutNode,
  type LayoutSnapshot,
  type LayoutSpace,
  type VersionedLayout,
  type WorktreeReceipt,
} from "./contract/document.ts";

export {
  AGENT_PRESETS,
  MAX_LAYOUT_NAME_LENGTH,
  MAX_SPLIT_WEIGHT,
  MAX_TERMINAL_COMMAND_LENGTH,
  isAbsoluteFilePath,
  isUnsupportedIntent,
  layoutIntentKinds,
  layoutIntentSchema,
  movePaneZoneSchema,
  newWorktreeSchema,
  terminalLaunchSchema,
  terminalPlacementSchema,
  worktreeBranchSchema,
  worktreeNameSchema,
  type AgentPreset,
  type LayoutIntent,
  type MovePaneIntent,
  type RenamePaneIntent,
  type MovePaneTarget,
  type MovePaneZone,
  type NewWorktree,
  type SplitDirection,
  type TerminalLaunch,
  type TerminalPlacement,
} from "./contract/intents.ts";

export {
  AGENT_AVAILABILITY_PATH,
  agentAvailabilitySchema,
  agentAvailabilityTargetSchema,
  layoutEditSchema,
  layoutReceiptSchema,
  layoutStreamEventSchema,
  layoutTargetSchema,
  layoutWatchTargetSchema,
  unsupportedLayoutIntentErrorSchema,
  readLayoutEvents,
  type AgentAvailability,
  type LayoutEdit,
  type LayoutReceipt,
  type LayoutRestored,
  type LayoutReleaseFailure,
  type LayoutStreamEvent,
} from "./contract/protocol.ts";

export {
  findFilePane,
  folderName,
  isFilePane,
  isTerminalPane,
  nodeFiles,
  nodeTerminals,
  paneName,
  paneTerminals,
  terminalPaneNodes,
  spaceDisplayName,
  spaceOfTerminal,
  spacePlace,
  spacePlaces,
  type SpaceNameOf,
  type SpaceNameSources,
  type TerminalSpace,
} from "./contract/spaces.ts";

export { applyRenamePane } from "./rename-pane.ts";
export { layoutIds } from "./ids.ts";
export { applyMovePane, type MovePaneInput, type MovePaneResult } from "./move-pane.ts";

export {
  OPEN_SPACE_COMMAND,
  spacePaletteItems,
  type SpacePaletteSnapshot,
} from "./palette-items.ts";
