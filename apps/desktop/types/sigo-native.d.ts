import type { Accessor } from "./nsh/index.d.ts";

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
  readonly lastDeepLink: string;
  readonly lastExternalUrl: string;
  readonly runtimeReady: boolean;
  readonly automationActive: boolean;
  readonly connectionState: string;
  readonly environmentId: string;
  readonly daemonPid: number;
  readonly terminalFontFamily: string;
  readonly terminalFontSizePx: number;
  readonly terminalOptionAsAlt: string;
  readonly secureKeyboardEntry: boolean;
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
}

export interface AccountSnapshot {
  readonly phase: "signedOut" | "signingIn" | "signedIn" | "failed";
  readonly serviceOrigin: string;
  readonly serverHost: string;
  readonly official: boolean;
  readonly accountId: string;
  readonly accountName: string;
  readonly accountEmail: string;
  readonly provider: string;
  readonly failureCode: string;
  readonly linkedNoticeServer: string;
  readonly linkedNoticeAccount: string;
  readonly hasCachedJwt: boolean;
  readonly jwtExpiresAtMs: number;
  readonly hasPendingConfirmation: boolean;
  readonly confirmId: number;
  readonly confirmActionKind: string;
  readonly confirmTitle: string;
  readonly confirmMessage: string;
  readonly confirmTarget: string;
  readonly confirmLabel: string;
  readonly confirmCancelLabel: string;
  readonly confirmDestructive: boolean;
  readonly revision: number;
}

export interface SigoAccountModule {
  snapshot(): Promise<Accessor<AccountSnapshot>>;
  signIn(provider: string): Promise<AccountSnapshot>;
  openBrowserAgain(): Promise<AccountSnapshot>;
  cancelSignIn(): Promise<AccountSnapshot>;
  signOut(): Promise<AccountSnapshot>;
  resolveConfirmation(id: number, confirmed: boolean): Promise<AccountSnapshot>;
}

export interface UpdaterSnapshot {
  readonly state: string;
  readonly currentVersion: string;
  readonly availableVersion: string;
  readonly minimumVersion: string;
  readonly releaseNotes: string;
  readonly releaseNotesUrl: string;
  readonly downloadUrl: string;
  readonly progressPercent: number;
  readonly errorMessage: string;
  readonly autoCheck: boolean;
  readonly dismissedVersion: string;
  readonly toastVisible: boolean;
  readonly bannerRequired: boolean;
  readonly restarting: boolean;
  readonly suppressConnectionNotices: boolean;
  readonly menuLabel: string;
  readonly menuEnabled: boolean;
  readonly disabled: boolean;
  readonly revision: number;
}

export interface SigoUpdaterModule {
  snapshot(): Promise<Accessor<UpdaterSnapshot>>;
  checkForUpdates(manual: boolean): Promise<UpdaterSnapshot>;
  downloadUpdate(): Promise<UpdaterSnapshot>;
  installAndRestart(): Promise<UpdaterSnapshot>;
  dismissUpdatePrompt(): Promise<UpdaterSnapshot>;
  setAutoCheckPreference(enabled: boolean): Promise<UpdaterSnapshot>;
  openReleaseNotes(): Promise<UpdaterSnapshot>;
  openDownloadUrl(): Promise<UpdaterSnapshot>;
  clearUpdateComplete(): Promise<UpdaterSnapshot>;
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

export interface UndoToastVm {
  readonly visible: boolean;
  readonly variant: string;
  readonly text: string;
  readonly detail: string;
  readonly canUndo: boolean;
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
  readonly zoomedPaneId: string;
  readonly spaces: readonly SpaceSummaryVm[];
  readonly tabs: readonly TabSummaryVm[];
  readonly panes: readonly PaneChromeVm[];
  readonly activeTreeJson: string;
  readonly peek: PeekSnapshotVm;
  readonly undoToast: UndoToastVm;
  readonly closedHistoryLen: number;
  readonly editWriteCount: number;
  readonly liveResizePresentCount: number;
  readonly lastCopiedTerminalId: string;
}

export interface SigoLayoutModule {
  snapshot(): Promise<Accessor<LayoutShellSnapshot>>;
  dispatch(intentJson: string): Promise<LayoutShellSnapshot>;
}

export interface ComputerSnapshot {
  readonly servicePhase: string;
  readonly daemonHolder: string;
  readonly daemonPid: number;
  readonly transportBannerVisible: boolean;
  readonly plannedRestartInFlight: boolean;
  readonly corePhase: string;
  readonly coreSocket: string;
  readonly coreSourceKind: string;
  readonly coreCount: number;
  readonly directoryFreshness: string;
  readonly powerState: string;
  readonly inputAllowed: boolean;
  readonly startupFailureVersion: string;
  readonly startupFailureCode: string;
  readonly startupFailureMessage: string;
  readonly startupFailureCount: number;
  readonly startupFailureAtMs: number;
  readonly degradedCount: number;
  readonly degradedSummary: string;
  readonly openAtLogin: boolean;
  readonly loginItemPolicy: string;
  readonly startedHidden: boolean;
  readonly windowOpen: boolean;
  readonly trayStatus: string;
  readonly directoryEventCount: number;
  readonly revision: number;
}

export interface SigoComputerModule {
  snapshot(): Promise<Accessor<ComputerSnapshot>>;
  retry(): Promise<ComputerSnapshot>;
  goOffline(): Promise<ComputerSnapshot>;
  goOnline(): Promise<ComputerSnapshot>;
  removeSigo(): Promise<ComputerSnapshot>;
  setOpenAtLogin(enabled: boolean): Promise<ComputerSnapshot>;
  selectCore(socket: string): Promise<ComputerSnapshot>;
}

export interface ComputerSpaceSnapshot {
  readonly id: string;
  readonly name: string;
  readonly coreId: string;
  readonly checkoutDirectory: string;
  readonly firstTerminalId: string;
}

export interface ComputerInboxEntrySnapshot {
  readonly environmentId: string;
  readonly computerName: string;
  readonly coreId: string;
  readonly terminalId: string;
  readonly title: string;
  readonly agent: string;
  readonly state: string;
  readonly group: string;
  readonly spaceName: string;
}

export interface ComputerEntrySnapshot {
  readonly environmentId: string;
  readonly name: string;
  readonly isSelf: boolean;
  readonly status: string;
  readonly serviceOnline: boolean;
  readonly generation: string;
  readonly verificationCode: string;
  readonly pendingExpiresAtMs: number;
  readonly statusMessage: string;
  readonly canCreate: boolean;
  readonly canRemove: boolean;
  readonly spaces: readonly ComputerSpaceSnapshot[];
  readonly terminalCount: number;
}

export interface ComputersSnapshot {
  readonly signedIn: boolean;
  readonly quota: number;
  readonly filter: string;
  readonly activeEnvironmentId: string;
  readonly activeSpaceId: string;
  readonly activePaneId: string;
  readonly activeTerminalId: string;
  readonly opening: boolean;
  readonly openingEnvironmentId: string;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly removeConfirmEnvironmentId: string;
  readonly removeConfirmName: string;
  readonly computers: readonly ComputerEntrySnapshot[];
  readonly inbox: readonly ComputerInboxEntrySnapshot[];
  readonly revision: number;
}

export interface SigoComputersModule {
  snapshot(): Promise<Accessor<ComputersSnapshot>>;
  refresh(): Promise<ComputersSnapshot>;
  setFilter(filter: string): Promise<ComputersSnapshot>;
  retryComputer(environmentId: string): Promise<ComputersSnapshot>;
  requestRemoveComputer(environmentId: string): Promise<ComputersSnapshot>;
  cancelRemoveComputer(): Promise<ComputersSnapshot>;
  confirmRemoveComputer(environmentId: string): Promise<ComputersSnapshot>;
  historyBack(): Promise<ComputersSnapshot>;
  historyForward(): Promise<ComputersSnapshot>;
}

export interface NativeMenuItemVm {
  readonly id: string;
  readonly menu: string;
  readonly title: string;
  readonly shortcutLabel: string;
  readonly displayLabel: string;
  readonly accelerator: string;
  readonly enabled: boolean;
  readonly generation: number;
  readonly targetSpaceId: string;
}

export interface RegisteredKeyBindingVm {
  readonly action: string;
  readonly keystroke: string;
  readonly when: string;
  readonly repeat: boolean;
  readonly scope: string;
  readonly label: string;
}

export interface ShortcutsSnapshot {
  readonly preferencesJson: string;
  readonly paletteMemoryJson: string;
  readonly paletteFavoritesJson: string;
  readonly paletteOpen: boolean;
  readonly paletteInitialScope: string;
  readonly paletteQuery: string;
  readonly paletteScopeStack: readonly string[];
  readonly paletteSelectedId: string;
  readonly paletteActionsOpen: boolean;
  readonly paletteQuickSwitchPhase: string;
  readonly paletteRestorePaneId: string;
  readonly settingsOpen: boolean;
  readonly settingsSection: string;
  readonly scratchOpen: boolean;
  readonly newTerminalDialogOpen: boolean;
  readonly newTerminalTargetSpaceId: string;
  readonly pageZoomSteps: number;
  readonly diagnosticOpen: boolean;
  readonly diagnosticFocused: boolean;
  readonly diagnosticContext: string;
  readonly diagnosticLastChord: string;
  readonly diagnosticLastOwner: string;
  readonly diagnosticLastAction: string;
  readonly diagnosticLastExecutable: boolean;
  readonly menuGeneration: number;
  readonly menuTargetSpaceId: string;
  readonly menuTargetPaneId: string;
  readonly menuItems: readonly NativeMenuItemVm[];
  readonly keymapRevision: number;
  readonly registeredBindings: readonly RegisteredKeyBindingVm[];
  readonly terminalPassChords: readonly string[];
  readonly lastCommandAction: string;
  readonly lastCommandOutcome: string;
  readonly commandDispatchCount: number;
  readonly revision: number;
}

export interface SigoShortcutsModule {
  snapshot(): Promise<Accessor<ShortcutsSnapshot>>;
  savePreferences(preferencesJson: string): Promise<ShortcutsSnapshot>;
  resetAll(): Promise<ShortcutsSnapshot>;
  savePaletteMemory(memoryJson: string): Promise<ShortcutsSnapshot>;
  savePaletteFavorites(favoritesJson: string): Promise<ShortcutsSnapshot>;
  syncRuntimeBindings(payloadJson: string): Promise<ShortcutsSnapshot>;
  syncPaletteState(updateJson: string): Promise<ShortcutsSnapshot>;
  setSettingsState(open: boolean, section: string): Promise<ShortcutsSnapshot>;
  syncDiagnosticState(updateJson: string): Promise<ShortcutsSnapshot>;
  openPalette(scope: string, restorePaneId: string): Promise<ShortcutsSnapshot>;
  closePalette(): Promise<ShortcutsSnapshot>;
  toggleScratch(): Promise<ShortcutsSnapshot>;
  recordSpaceVisit(spaceId: string): Promise<void>;
  focusTerminalPane(paneId: string): Promise<void>;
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

export interface SigoInboxModule {
  snapshot(): Promise<Accessor<InboxSnapshotVm>>;
  refresh(): Promise<InboxSnapshotVm>;
  nextNeedsYou(): Promise<InboxJumpResultVm>;
  openEntry(coreId: string, terminalId: string): Promise<InboxJumpResultVm>;
  markEntry(coreId: string, terminalId: string, action: string): Promise<InboxSnapshotVm>;
  toggleCollapsed(): Promise<InboxSnapshotVm>;
  toggleGroup(group: string): Promise<InboxSnapshotVm>;
  handoffState(): Promise<HandoffStateVm>;
}

export const SigoShell: SigoShellModule;
export const SigoLayout: SigoLayoutModule;
export const SigoChat: SigoChatModule;
export const SigoAccount: SigoAccountModule;
export const SigoComputers: SigoComputersModule;
export const SigoUpdater: SigoUpdaterModule;
export const SigoComputer: SigoComputerModule;
export const SigoShortcuts: SigoShortcutsModule;
export const SigoInbox: SigoInboxModule;
