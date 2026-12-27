// Zod schemas for native NSH Desktop layout/workbench automation snapshots (`SIGO-1053`).
import { z } from "zod";

export const spaceSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  folder: z.string(),
  tabCount: z.number(),
  active: z.boolean(),
});

export const tabSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  paneCount: z.number(),
  available: z.boolean(),
  active: z.boolean(),
});

export const paneChromeSchema = z.object({
  paneId: z.string(),
  terminalId: z.string(),
  title: z.string(),
  agentState: z.string(),
  controlState: z.string(),
  cols: z.number(),
  rows: z.number(),
  visible: z.boolean(),
  focused: z.boolean(),
  zoomed: z.boolean(),
  solo: z.boolean(),
  exited: z.boolean(),
  fitLocked: z.boolean(),
});

export const peekHelperSchema = z.object({
  terminalId: z.string(),
  title: z.string(),
  agentState: z.string(),
});

export const peekSnapshotSchema = z.object({
  open: z.boolean(),
  paneId: z.string(),
  terminalId: z.string(),
  title: z.string(),
  parentTerminalId: z.string(),
  parentTitle: z.string(),
  agentState: z.string(),
  controlMode: z.string(),
  fitMode: z.string(),
  boardState: z.string(),
  loading: z.boolean(),
  exited: z.boolean(),
  exitCode: z.number(),
  hasExitCode: z.boolean(),
  cols: z.number(),
  rows: z.number(),
  menuOpen: z.boolean(),
  depth: z.number(),
  helpers: z.array(peekHelperSchema),
});

export const worktreeEntrySchema = z.object({
  path: z.string(),
  branch: z.string(),
  head: z.string(),
  spaceId: z.string(),
  spaceName: z.string(),
  isMain: z.boolean(),
});

export const worktreePickerSchema = z.object({
  open: z.boolean(),
  query: z.string(),
  error: z.string(),
  sourceCommonDir: z.string(),
  sourceCheckout: z.string(),
  entries: z.array(worktreeEntrySchema),
});

export const undoToastSchema = z.object({
  visible: z.boolean(),
  variant: z.string(),
  text: z.string(),
  detail: z.string(),
  canUndo: z.boolean(),
});

export const stagePaneRectSchema = z.object({
  paneId: z.string(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  visible: z.boolean(),
  zoomed: z.boolean(),
  alone: z.boolean(),
});

export const stageDividerRectSchema = z.object({
  splitId: z.string(),
  axis: z.string(),
  dividerIndex: z.number(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  containerExtent: z.number(),
});

export const layoutSnapshotSchema = z.object({
  connected: z.boolean(),
  coreId: z.string(),
  version: z.number(),
  windowTitle: z.string(),
  theme: z.string(),
  fullScreen: z.boolean(),
  sidebarToggleX: z.number(),
  searchIconX: z.number(),
  sidebarToggleAlignedWithSearch: z.boolean(),
  activeSpaceId: z.string(),
  activeTabId: z.string(),
  focusedPaneId: z.string(),
  waitingPaneIds: z.array(z.string()).optional(),
  pendingInputRecoveryIds: z.array(z.string()).optional(),
  closingPaneIds: z.array(z.string()).optional(),
  zoomedPaneId: z.string(),
  spaces: z.array(spaceSummarySchema),
  tabs: z.array(tabSummarySchema),
  panes: z.array(paneChromeSchema),

  stagePanes: z.array(stagePaneRectSchema).optional(),
  keptPanes: z.array(stagePaneRectSchema).optional(),
  stageDividers: z.array(stageDividerRectSchema).optional(),
  stageGap: z.number().optional(),
  paneResize: z
    .object({
      paneId: z.string(),
      dividers: z.array(
        z.object({
          splitId: z.string(),
          dividerIndex: z.number(),
          firstPercent: z.number(),
          secondPercent: z.number(),
          active: z.boolean(),
          firstSmallest: z.boolean(),
          secondSmallest: z.boolean(),
        }),
      ),
      stoppedId: z.number(),
      stoppedPaneId: z.string(),
    })
    .optional(),
  peek: peekSnapshotSchema,
  undoToast: undoToastSchema,
  worktreePicker: worktreePickerSchema.optional(),
  closedHistoryLen: z.number(),
  editWriteCount: z.number(),
  liveResizePresentCount: z.number(),
  lastCopiedTerminalId: z.string(),
});

/** What the person chose for the sidebar and the Files rail (`SidebarChromeController`). */
export const sidebarChromeSchema = z.object({
  sidebarCollapsed: z.boolean(),
  filesRailOpen: z.boolean(),
  computerFolds: z.array(z.object({ environmentId: z.string(), open: z.boolean() })),
  machineFolds: z.array(
    z.object({ environmentId: z.string(), machineId: z.string(), open: z.boolean() }),
  ),
});
export type SidebarChromeSnapshot = z.infer<typeof sidebarChromeSchema>;

export type LayoutShellSnapshot = z.infer<typeof layoutSnapshotSchema>;
