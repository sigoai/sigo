/**
 * Per-pane chrome projection slice types (`SigoProjection.paneChrome(paneId)`).
 *
 * Ownership: `SIGO-1118` (PaneChrome three-state focus, 32px header, and in-pane bars).
 */
export interface PaneChromeSliceVm {
  readonly paneId: string;
  readonly environmentId: string;
  readonly coreId: string;
  readonly terminalId: string;
  readonly title: string;
  readonly cwd: string | null;
  readonly progress: number | null;
  readonly programKey: string | null;
  readonly programName: string | null;
  readonly isAgent: boolean;
  readonly agentState: string | null;
  readonly chatAvailable: boolean;
  readonly controlState: string;
  readonly otherHolder: string;
  readonly viewerPresence: string;
  readonly viewers: readonly string[];
  readonly attentionMessage: string | null;
  readonly isRemoteMachine: boolean;
  readonly machineName: string | null;
  readonly filePath: string | null;
  readonly cols: number;
  readonly rows: number;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly solo: boolean;
  readonly exited: boolean;
  readonly exitCode: number | null;
  readonly fitLocked: boolean;
}
