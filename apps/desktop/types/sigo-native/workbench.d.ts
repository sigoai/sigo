import type { Accessor } from "../nsh/index.d.ts";
import type { PaneResizeVm } from "./pane-resize.d.ts";

/** Which coding agents this computer has (`SigoLayout.agentAvailability()`). */
export type AgentPresetAvailability = "available" | "missing" | "unspecified";

export interface AgentAvailabilityVm {
  readonly claude: AgentPresetAvailability | (string & {});
  readonly codex: AgentPresetAvailability | (string & {});
  readonly opencode: AgentPresetAvailability | (string & {});
  readonly antigravity: AgentPresetAvailability | (string & {});
}

export interface PaneSummarySnapshot {
  readonly paneId: string;
  readonly terminalId: string;
  /** Changes each time a terminal is mounted into this pane, even the same terminal id. */
  readonly mountKey: number;
  readonly title: string;
  readonly cols: number;
  readonly rows: number;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly controlState: string;
  readonly otherHolder: string;
  readonly viewers: readonly string[];
  readonly viewerPresenceLabel: string;
  readonly scrollbackRowsFromBottom: number;
  readonly atBottom: boolean;
  /** `"earliest"` or `"trimmed"` at the top of local history; empty elsewhere and without scrollable history. */
  readonly historyBoundary: "" | "earliest" | "trimmed";
  readonly searchOpen: boolean;
  readonly searchQuery: string;
  readonly searchCaseSensitive: boolean;
  readonly searchMatchTotal: number;
  readonly searchActiveIndex: number;
  readonly fontFamily: string;
  readonly fontSizePx: number;
  readonly passwordInput: boolean;
  readonly keyboardAccess: string;
  readonly inputGated: boolean;
  readonly isRemoteMachine: boolean;
  readonly kittyPlacementCount: number;
}

export interface ShellSnapshot {
  readonly windowTitle: string;
  readonly statusLabel: string;
  readonly counter: number;
  readonly revision: number;
  readonly reducedMotion: boolean;
  readonly openAtLogin: boolean;
  readonly lastExternalUrl: string;
  readonly runtimeReady: boolean;
  readonly automationActive: boolean;
  readonly connectionState: string;
  readonly environmentId: string;
  readonly daemonPid: number;
  readonly terminalFontFamily: string;
  readonly terminalFontSizePx: number;
  readonly terminalOptionAsAlt: string;
  readonly terminalColorScheme: string;
  readonly terminalCopyOnSelect: boolean;
  readonly secureKeyboardEntry: boolean;
  readonly secureKeyboardEntryManual: boolean;
  readonly panes: readonly PaneSummarySnapshot[];
}

export interface SigoShellModule {
  snapshot(): Promise<Accessor<ShellSnapshot>>;
  dispatch(intentJson: string): Promise<ShellSnapshot>;
  increment(): Promise<ShellSnapshot>;
  runtimeReady(): boolean;
  automationEnabled(): boolean;
  reduceTransparency(): boolean;
  /** Asks for files or folders and returns their paths, empty when the person cancels. */
  choosePaths(): Promise<string[]>;
}

export interface SpaceSummaryVm {
  readonly id: string;
  readonly name: string;
  readonly folder: string;
  readonly tabCount: number;
  readonly active: boolean;
}

export interface TabSummaryVm {
  readonly id: string;
  readonly name: string;
  readonly paneCount: number;
  readonly available: boolean;
  readonly active: boolean;
}

export interface PaneChromeVm {
  readonly paneId: string;
  readonly terminalId: string;
  readonly title: string;
  readonly agentState: string;
  readonly controlState: string;
  readonly cols: number;
  readonly rows: number;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly solo: boolean;
  readonly exited: boolean;
  readonly fitLocked: boolean;
}

export interface PeekHelperVm {
  readonly terminalId: string;
  readonly title: string;
  readonly agentState: string;
}

export interface PeekSnapshotVm {
  readonly open: boolean;
  readonly paneId: string;
  readonly terminalId: string;
  readonly title: string;
  readonly parentTerminalId: string;
  readonly parentTitle: string;
  readonly agentState: string;
  readonly controlMode: string;
  readonly fitMode: string;
  readonly boardState: string;
  readonly loading: boolean;
  readonly exited: boolean;
  readonly exitCode: number;
  readonly hasExitCode: boolean;
  readonly cols: number;
  readonly rows: number;
  readonly menuOpen: boolean;
  readonly depth: number;
  readonly helpers: readonly PeekHelperVm[];
}

export interface WorktreeEntryVm {
  readonly path: string;
  readonly branch: string;
  readonly head: string;
  readonly spaceId: string;
  readonly spaceName: string;
  readonly isMain: boolean;
}

export interface WorktreePickerVm {
  readonly open: boolean;
  readonly mode?: string;
  readonly query: string;
  readonly error: string;
  readonly sourceCommonDir: string;
  readonly sourceCheckout: string;
  readonly entries: readonly WorktreeEntryVm[];
}

export interface UndoToastVm {
  readonly visible: boolean;
  /** Identity of the shown notice; changes whenever it is shown again or its text changes. */
  readonly seq: number;
  readonly variant: string;
  readonly text: string;
  readonly detail: string;
  readonly canUndo: boolean;
}

/** Asks before a close that would end an agent at work. */
export interface CloseQuestionVm {
  /** Names the question in the answer. */
  readonly seq: number;
  /** `"pane"`, `"tab"` or `"space"`. */
  readonly kind: string;
  /** Name of the Space, when one closes. */
  readonly name: string;
  /** Titles of the agents that work. */
  readonly working: readonly string[];
  /** Titles of the agents that wait for the person. */
  readonly waiting: readonly string[];
}

/** What removing the worktree of a Space would mean, read before the question is asked. */
export interface WorktreeStateVm {
  readonly path: string;
  /** Empty when no branch is checked out. */
  readonly branch: string;
  readonly changedFiles: number;
  readonly removable: boolean;
  /** Why it cannot be removed, as a sentence; empty when it can. */
  readonly reason: string;
}

export interface StagePaneRectVm {
  readonly paneId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly visible: boolean;
  readonly zoomed: boolean;
  /** Its tab has no other pane. */
  readonly alone: boolean;
}

export interface StageDividerRectVm {
  readonly splitId: string;
  readonly axis: string;
  readonly dividerIndex: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly containerExtent: number;
}

export interface LayoutShellSnapshot {
  readonly connected: boolean;
  /** Computer whose layout this is. `coreId` alone can repeat across Computers. */
  readonly environmentId: string;
  readonly coreId: string;
  readonly version: number;
  readonly revision: number;
  readonly windowTitle: string;
  readonly theme: string;
  readonly fullScreen: boolean;
  readonly sidebarToggleX: number;
  readonly searchIconX: number;
  readonly sidebarToggleAlignedWithSearch: boolean;
  readonly activeSpaceId: string;
  readonly activeTabId: string;
  readonly focusedPaneId: string;
  readonly waitingPaneIds?: readonly string[];
  readonly pendingInputRecoveryIds?: readonly string[];
  readonly closingPaneIds: readonly string[];
  readonly paneEditFrame: number;
  readonly paneEditNotice?: string;
  readonly paneEditNoticeId?: number;
  readonly zoomedPaneId: string;
  /** Where the focus can move from the focused pane. */
  readonly focusDirections: readonly ("left" | "right" | "up" | "down")[];
  readonly spaces: readonly SpaceSummaryVm[];
  readonly tabs: readonly TabSummaryVm[];
  readonly panes: readonly PaneChromeVm[];
  readonly activeTreeJson: string;
  readonly stagePanes: readonly StagePaneRectVm[];
  /** Hidden panes of tabs that were in front before, which stay mounted to come back at once. */
  readonly keptPanes: readonly StagePaneRectVm[];
  readonly stageDividers?: readonly StageDividerRectVm[];
  readonly stageGap?: number;
  readonly paneResize?: PaneResizeVm;
  readonly peek: PeekSnapshotVm;
  readonly undoToast: UndoToastVm;
  readonly closeQuestion?: CloseQuestionVm | null;
  /** Terminals of closes on this core. Their programs end, so no list shows them any more. */
  readonly closingTerminalIds: readonly string[];
  readonly worktreePicker: WorktreePickerVm;
  readonly closedHistoryLen: number;
  readonly editWriteCount: number;
  readonly liveResizePresentCount: number;
  readonly lastCopiedTerminalId: string;
}

export interface SigoLayoutModule {
  snapshot(): Promise<Accessor<LayoutShellSnapshot>>;
  dispatch(intentJson: string): Promise<LayoutShellSnapshot>;
  resolveDropZone(queryJson: string): string;
  agentAvailability(): Promise<AgentAvailabilityVm>;
  worktreeState(environmentId: string, coreId: string, spaceId: string): Promise<WorktreeStateVm>;
  /** Deletes the folder, ends the programs of the Space and closes it. The branch stays. */
  removeWorktree(
    environmentId: string,
    coreId: string,
    spaceId: string,
    discardChanges: boolean,
  ): Promise<void>;
}

export interface ChatViewModesSnapshot {
  readonly paneModesJson: string;
  readonly terminalPrefsJson: string;
  readonly revision: number;
}

/** One row of an open Chat: `json` is its `sigo.chat.v1.ChatRow`. */
export interface ChatRowVm {
  readonly id: string;
  readonly json: string;
}

/** Calls return JSON of `sigo.chat.v1` messages; a refusal is `null` when there is none. */
export interface SigoChatModule {
  viewModes(): Promise<Accessor<ChatViewModesSnapshot>>;
  getViewMode(paneId: string, terminalId: string): string;
  setViewMode(paneId: string, terminalId: string, mode: string): Promise<ChatViewModesSnapshot>;
  /** Opens a view of a pane's terminal and returns its id. It is followed until `close`. */
  open(paneId: string, environmentId: string, coreId: string, terminalId: string): string;
  rows(viewId: string): Promise<Accessor<readonly ChatRowVm[]>>;
  /** JSON of `{connection, state, sent, answeredHere}`; `state` is everything but the rows. */
  view(viewId: string): Promise<Accessor<string>>;
  close(viewId: string): void;
  /** Tries a failed connection again without waiting. */
  retry(viewId: string): void;
  loadOlder(viewId: string): Promise<void>;
  readDetail(viewId: string, id: string): Promise<string>;
  readCommands(viewId: string): Promise<string>;
  readChoices(viewId: string, setting: string): Promise<string>;
  send(
    viewId: string,
    text: string,
    images: readonly string[],
    replaceDraft: boolean,
  ): Promise<string>;
  putImage(viewId: string, mediaType: string, bytes: Uint8Array): Promise<string>;
  /** `answersJson` is `[{questionId, optionIds, text}]`, one for each question. */
  answer(viewId: string, requestId: string, answersJson: string): Promise<string>;
  pressKey(viewId: string, panelId: string, key: string): Promise<string>;
  pressText(viewId: string, panelId: string, text: string): Promise<string>;
  stop(viewId: string): Promise<string>;
  set(viewId: string, setting: string, choice: string): Promise<string>;
}
