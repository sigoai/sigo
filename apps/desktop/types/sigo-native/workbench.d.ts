import type { Accessor } from "../nsh/index.d.ts";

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
  readonly filePeekOpen: boolean;
  readonly filePeekPath: string;
  readonly filePeekCanOpenExternally: boolean;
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
  readonly loading: boolean;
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

export interface StagePaneRectVm {
  readonly paneId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly visible: boolean;
  readonly zoomed: boolean;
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
  readonly coreId: string;
  readonly version: number;
  readonly revision: number;
  readonly windowTitle: string;
  readonly theme: string;
  readonly fullScreen: boolean;
  readonly sidebarCollapsed: boolean;
  readonly sidebarToggleX: number;
  readonly searchIconX: number;
  readonly sidebarToggleAlignedWithSearch: boolean;
  readonly activeSpaceId: string;
  readonly activeTabId: string;
  readonly focusedPaneId: string;
  readonly waitingPaneIds?: readonly string[];
  readonly pendingInputRecoveryIds?: readonly string[];
  readonly closingPaneIds?: readonly string[];
  readonly paneEditFrame: number;
  readonly paneEditNotice?: string;
  readonly paneEditNoticeId?: number;
  readonly zoomedPaneId: string;
  readonly spaces: readonly SpaceSummaryVm[];
  readonly tabs: readonly TabSummaryVm[];
  readonly panes: readonly PaneChromeVm[];
  readonly activeTreeJson: string;
  readonly stagePanes?: readonly StagePaneRectVm[];
  readonly stageDividers?: readonly StageDividerRectVm[];
  readonly stageGap?: number;
  readonly peek: PeekSnapshotVm;
  readonly undoToast: UndoToastVm;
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
}

export interface ChatViewModesSnapshot {
  readonly paneModesJson: string;
  readonly terminalPrefsJson: string;
  readonly revision: number;
}

export interface SigoChatModule {
  viewModes(): Promise<Accessor<ChatViewModesSnapshot>>;
  getViewMode(paneId: string, terminalId: string): string;
  setViewMode(paneId: string, terminalId: string, mode: string): Promise<ChatViewModesSnapshot>;
  open(paneId: string, terminalId: string, coreId: string, envId: string): string;
  snapshot(sessionId: string): string;
  nextSnapshot(sessionId: string, afterVersion: number): Promise<string>;
  sendMessage(sessionId: string, text: string, replaceDraft: boolean): Promise<string>;
  answerPermission(
    sessionId: string,
    entryId: string,
    keysJson: string,
    label: string,
  ): Promise<string>;
  decideOperationApproval(requestId: string, decision: "approve" | "decline"): Promise<string>;
  stopTurn(sessionId: string): Promise<string>;
  loadOlder(sessionId: string): Promise<string>;
  setConfig(sessionId: string, configId: string, value: string): Promise<string>;
  clearDraftConflict(sessionId: string): boolean;
  retry(sessionId: string): boolean;
  close(sessionId: string): boolean;
  nowMs(): number;
}

export interface InboxEntryVm {
  readonly environmentId: string;
  readonly coreId: string;
  readonly terminalId: string;
  readonly group: string;
  readonly state: string;
  readonly title: string;
  readonly agent: string;
  readonly kind: string;
  readonly cwd: string;
  readonly parentTerminalId: string;
  readonly depth: number;
  readonly unread: boolean;
  readonly muted: boolean;
  readonly snoozed: boolean;
  readonly pinned: boolean;
  readonly since: number;
  readonly turn: number;
}

export interface InboxGroupVm {
  readonly label: string;
  readonly count: number;
  readonly collapsed: boolean;
}

export interface InboxFallbackVm {
  readonly environmentId: string;
  readonly coreId: string;
  readonly terminalId: string;
  readonly title: string;
}

export interface InboxJumpResultVm {
  readonly jumped: boolean;
  readonly coreId: string;
  readonly terminalId: string;
  readonly paneId: string;
  readonly isPeek: boolean;
}

export interface InboxSnapshotVm {
  readonly connected: boolean;
  readonly inboxCollapsed: boolean;
  readonly needsYouCount: number;
  readonly hasFallback: boolean;
  readonly fallback: readonly InboxFallbackVm[];
  readonly groups: readonly InboxGroupVm[];
  readonly entries: readonly InboxEntryVm[];
  readonly handoffActive: boolean;
  readonly handoffTerminalId: string;
  readonly handoffTitle: string;
  readonly handoffLeftAt: number;
  readonly handoffExpiresAt: number;
  readonly revision: number;
}

export interface HandoffStateVm {
  readonly phase: string;
  readonly away: boolean;
  readonly focusedCoreId: string;
  readonly focusedTerminalId: string;
  readonly focusedSinceMs: number;
  readonly handoffActive: boolean;
  readonly handoffTerminalId: string;
  readonly handoffTitle: string;
  readonly handoffLeftAt: number;
  readonly handoffExpiresAt: number;
  readonly focusReportsSent: number;
  readonly presenceReportsSent: number;
  readonly revision: number;
}

export interface ScratchSnapshot {
  readonly open: boolean;
  readonly phase: string;
  readonly paneId: string;
  readonly terminalId: string;
  readonly root: string;
  readonly name: string;
  readonly heading: string;
  readonly zoomed: boolean;
  readonly focusTarget: string;
  readonly pasteMenuEnabled: boolean;
  readonly searchCommandEnabled: boolean;
  readonly searchOpen: boolean;
  readonly observing: boolean;
  readonly pasteGeneration: number;
  readonly generation: number;
  readonly error: string;
  readonly recoveryAction: string;
  readonly rootSource: string;
  readonly spaceId: string;
  readonly foregroundBusy: boolean;
  readonly canOpen: boolean;
  readonly disabledReason: string;
  readonly needsSpace: boolean;
  readonly openAsPaneBusy: boolean;
  readonly heightRatio: number;
  readonly heightPx: number;
  readonly stageWidthPx: number;
  readonly stageHeightPx: number;
  readonly sheetWidthPx: number;
  readonly sheetHeightPx: number;
  readonly cols: number;
  readonly rows: number;
  readonly pendingInputBytes: number;
  readonly hasLiveSession: boolean;
  readonly revision: number;
}

export interface OpenAsPaneOutcome {
  readonly ok: boolean;
  readonly spaceId: string;
  readonly tabId: string;
  readonly paneId: string;
  readonly terminalId: string;
  readonly error: string;
  readonly recoveryAction: string;
}

export interface SigoScratchModule {
  snapshot(): Promise<Accessor<ScratchSnapshot>>;
  toggle(): Promise<ScratchSnapshot>;
  open(): Promise<ScratchSnapshot>;
  close(): ScratchSnapshot;
  toggleZoom(): Promise<ScratchSnapshot>;
  setZoomed(zoomed: boolean): ScratchSnapshot;
  setFocus(target: string): Promise<ScratchSnapshot>;
  setSearchOpen(open: boolean): Promise<ScratchSnapshot>;
  retry(): ScratchSnapshot;
  openForSpace(spaceId: string): ScratchSnapshot;
  cancelSpacePicker(): ScratchSnapshot;
  completeSpacePickerCancel(): ScratchSnapshot;
  dismissError(): ScratchSnapshot;
  openAsPane(): Promise<OpenAsPaneOutcome>;
  setStageGeometry(width: number, height: number): ScratchSnapshot;
  setSheetHeight(height: number): ScratchSnapshot;
  setSheetSize(width: number, height: number): ScratchSnapshot;
}

export interface InboxDeviceApproval {
  readonly environmentId: string;
  readonly deviceId: string;
  readonly name: string;
  readonly code: string;
  readonly expiresAtMs: number;
}

export interface SigoInboxModule {
  deviceApprovals(): Promise<readonly InboxDeviceApproval[]>;
  approveDevice(
    environmentId: string,
    deviceId: string,
    code: string,
    expiresAtMs: number,
  ): Promise<boolean>;
  refresh(): Promise<InboxSnapshotVm>;
  openEntry(coreId: string, terminalId: string): Promise<InboxJumpResultVm>;
  markEntry(coreId: string, terminalId: string, action: string): Promise<InboxSnapshotVm>;
  toggleCollapsed(): Promise<InboxSnapshotVm>;
  toggleGroup(group: string): Promise<InboxSnapshotVm>;
  handoffState(): Promise<HandoffStateVm>;
}
