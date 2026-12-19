import type { Accessor } from "./nsh/index.d.ts";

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

export interface WebTabVm {
  readonly tabId: string;
  readonly route: string;
  readonly title: string;
  readonly active: boolean;
}

export interface WebSurfaceSnapshot {
  readonly mounted: boolean;
  readonly ready: boolean;
  readonly visible: boolean;
  readonly activeTabId: string;
  readonly activeRoute: string;
  readonly activeTitle: string;
  readonly mountedTabs: number;
  readonly openTabs: readonly WebTabVm[];
  readonly peekOpen: boolean;
  readonly peekTabId: string;
  readonly peekRoute: string;
  readonly peekTitle: string;
  readonly theme: string;
  readonly resolvedTheme: string;
  readonly density: string;
  readonly reducedMotion: boolean;
  readonly devOrigin: string;
  readonly serviceOrigin: string;
  readonly accountId: string;
  readonly lastFocusTarget: string;
  readonly blockedBridgeCount: number;
  readonly blockedNavigationCount: number;
  readonly storeWipeCount: number;
  readonly lastWipedAccountId: string;
  readonly lastWipedStoreUuid: string;
  readonly revision: number;
}

export interface SigoWebSurfaceModule {
  snapshot(): Promise<Accessor<WebSurfaceSnapshot>>;
  openTab(tabId: string, route: string, title: string): Promise<WebSurfaceSnapshot>;
  selectTab(tabId: string): Promise<WebSurfaceSnapshot>;
  closeTab(tabId: string): Promise<WebSurfaceSnapshot>;
  hide(): Promise<WebSurfaceSnapshot>;
  openExplainerPeek(route: string, title: string): Promise<WebSurfaceSnapshot>;
  pinExplainerPeek(): Promise<WebSurfaceSnapshot>;
  closeExplainerPeek(): Promise<WebSurfaceSnapshot>;
  focusWeb(restoreCaret: boolean): Promise<WebSurfaceSnapshot>;
  focusPane(paneId: string): Promise<WebSurfaceSnapshot>;
  setAppearance(theme: string, density: string): Promise<WebSurfaceSnapshot>;
}
