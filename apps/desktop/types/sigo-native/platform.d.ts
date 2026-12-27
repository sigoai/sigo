import type { Accessor } from "../nsh/index.d.ts";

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
  readonly credentialSource: string;
  readonly canManagePersonalAccessTokens: boolean;
  readonly serviceSwitchError: string;
  readonly relayOrigin: string;
  readonly hasCachedJwt: boolean;
  readonly jwtExpiresAtMs: number;
  readonly unreachedComputers: readonly string[];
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
  signIn(): Promise<AccountSnapshot>;
  openBrowserAgain(): Promise<AccountSnapshot>;
  cancelSignIn(): Promise<AccountSnapshot>;
  signOut(): Promise<AccountSnapshot>;
  dismissUnreachedComputers(): Promise<void>;
  resolveConfirmation(id: number, confirmed: boolean): Promise<AccountSnapshot>;
  switchServiceOrigin(address: string): Promise<AccountSnapshot>;
  restoreOfficialServer(): Promise<AccountSnapshot>;
  clearServiceSwitchError(): Promise<AccountSnapshot>;
  approveDeviceCode(userCode: string, approve: boolean): Promise<string>;
  deleteAccount(): Promise<string>;
  fetchCloudUsage(): Promise<string>;
  listPersonalAccessTokens(): Promise<string>;
  createPersonalAccessToken(name: string, expiresInDays: number): Promise<string>;
  revokePersonalAccessToken(id: string): Promise<string>;
}

/** Where this copy of Sigo stands with its next version, one state at a time. */
export type UpdateState =
  | { readonly kind: "upToDate"; readonly confirmed: boolean }
  | { readonly kind: "checking" }
  | { readonly kind: "available"; readonly version: string; readonly selfInstall: boolean }
  | { readonly kind: "downloading"; readonly version: string; readonly percent: number }
  | { readonly kind: "preparing"; readonly version: string }
  | { readonly kind: "ready"; readonly version: string }
  | { readonly kind: "restarting"; readonly version: string }
  | { readonly kind: "failed"; readonly step: "check" | "download" | "install" };

export interface UpdaterSnapshot {
  readonly state: UpdateState;
  readonly currentVersion: string;
  /** The lowest version that may still run, while this one is older. */
  readonly requiredVersion?: string | null;
  /** This launch follows an update that nobody was told about yet. */
  readonly justUpdated: boolean;
  /** The user has not been told about the version in `state` yet. */
  readonly announce: boolean;
  readonly autoCheck: boolean;
  readonly disabled: boolean;
  readonly menuLabel: string;
  readonly menuEnabled: boolean;
}

/** A window's outer frame in whole points, in screen coordinates. */
export interface WindowBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** What an update restart brings back. */
export interface UpdateHandoffReceipt {
  readonly targetVersion: string;
  readonly releaseNotesUrl: string;
  readonly route: string;
  readonly activeTab: string;
  readonly windowBounds?: WindowBounds | null;
  readonly silent: boolean;
}

/** Calls that return nothing at once throw when they fail. */
export interface SigoUpdaterModule {
  snapshot(): Promise<Accessor<UpdaterSnapshot>>;
  checkForUpdates(): void;
  /** Downloads the newest version, or opens its page when Sigo cannot replace itself. */
  updateNow(): void;
  /** Settles only when the update could not be installed, or right before Sigo quits. */
  installAndRestart(): Promise<void>;
  markAnnounced(): void;
  clearJustUpdated(): void;
  setAutoCheckPreference(enabled: boolean): void;
  openReleaseNotes(): void;
  openDownloadPage(): void;
  /** Reports what the next update restart brings back. */
  recordWindowContext(route: string, activeTab: string, windowBounds: WindowBounds): void;
  /** The context of the update restart that led to this launch, or null. */
  restoredHandoff(): UpdateHandoffReceipt | null;
}

export interface DegradedModuleSnapshot {
  readonly module: string;
  readonly code: string;
  readonly message: string;
  readonly recoveryAction: string;
}

export type LoginItemIssue =
  | "none"
  | "needsApproval"
  | "turnOnFailed"
  | "turnOffFailed"
  | "legacyItemKept";

/** What the service of this computer does, one state at a time (ADR-0101). */
export type HostService =
  | { readonly kind: "loading" | "starting" | "updating" | "running" }
  | { readonly kind: "unreachable"; readonly lostAtMs: number }
  | { readonly kind: "updateFailed"; readonly terminalsOpen: boolean; readonly details: string }
  | { readonly kind: "blocked"; readonly terminalsOpen: boolean }
  | { readonly kind: "turnedOff" }
  | {
      readonly kind: "startFailed";
      readonly attempts: number;
      readonly damaged: boolean;
      readonly details: string;
    }
  | { readonly kind: "updateDesktop" };

export interface ComputerSnapshot {
  readonly service: HostService;
  readonly actionError: string;
  readonly actionInFlight: boolean;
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
  readonly degradedCount: number;
  readonly degradedSummary: string;
  readonly degradedModules: readonly DegradedModuleSnapshot[];
  readonly openAtLogin: boolean;
  readonly loginItemPolicy: string;
  /** What keeps "Start at login" from being what the user chose. */
  readonly loginItemIssue: LoginItemIssue;
  readonly startedHidden: boolean;
  readonly windowOpen: boolean;
  readonly trayStatus: string;
  readonly directoryEventCount: number;
  readonly revision: number;
}

export type TrayItemAction =
  | "none"
  | "open-window"
  | "new-agent"
  | "sign-in"
  | "turn-off"
  | "turn-on"
  | "reconnect"
  | "update-download"
  | "update-install"
  | "update-open-download"
  | "quit";

export interface TrayItemProjection {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly action: TrayItemAction;
}

export interface TrayProjection {
  readonly status: string;
  /** The terminals of this computer are off, or not there yet. */
  readonly dimmed: boolean;
  readonly items: readonly TrayItemProjection[];
}

/** One Host daemon connection log entry. Its tokens are the wire values; the view labels them. */
export interface CoreLogEntryVm {
  readonly atMs: number;
  readonly kind: string;
  readonly detail: string;
  readonly scope: string | null;
  readonly stage: string | null;
  readonly code: string | null;
  readonly durationMs: number | null;
  readonly attempt: number | null;
  readonly generation: number | null;
  readonly outcome: string | null;
}

export type InstallCommandOutcome = "installed" | "failed";

export interface SigoComputerModule {
  snapshot(): Promise<Accessor<ComputerSnapshot>>;
  refresh(): Promise<ComputerSnapshot>;
  /** Retries the local core at once. */
  retry(): Promise<ComputerSnapshot>;
  turnOff(): Promise<ComputerSnapshot>;
  turnOn(): Promise<ComputerSnapshot>;
  /** After the service could not start or update. */
  tryAgain(): Promise<ComputerSnapshot>;
  /** When the other devices lost this computer. */
  reconnect(): Promise<ComputerSnapshot>;
  /** Whether the app ships a runtime for the command of `installSigoCommand`. */
  canInstallSigoCommand(): boolean;
  installSigoCommand(): Promise<InstallCommandOutcome>;
  removeSigo(): Promise<ComputerSnapshot>;
  setOpenAtLogin(enabled: boolean): Promise<ComputerSnapshot>;
  /** Opens Login Items in System Settings. */
  openLoginItemsSettings(): Promise<void>;
  selectCore(socket: string): Promise<ComputerSnapshot>;
  /** Oldest entry first. */
  coreLog(): Promise<readonly CoreLogEntryVm[]>;
  trayProjection(): Promise<Accessor<TrayProjection>>;
  clickTrayItem(itemId: string): Promise<void>;
  /** Quits Desktop. The service keeps running. */
  requestQuit(): Promise<void>;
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
  /** A development instance, listed under `Development` in Settings > Devices. */
  readonly development: boolean;
  readonly status: string;
  readonly serviceOnline: boolean;
  readonly lastSeenAtMs?: number | null;
  readonly latencyMs?: number | null;
  readonly generation: string;
  readonly verificationCode: string;
  readonly pendingExpiresAtMs: number;
  readonly statusMessage: string;
  readonly canCreate: boolean;
  readonly canRemove: boolean;
  readonly spaces: readonly ComputerSpaceSnapshot[];
  readonly terminalCount: number;
  /** The day (`2027-01-24`) by which Sigo on it must be updated. The Service sets it. */
  readonly updateBy?: string | null;
}

/** Another Sigo on this computer has, or shares, its place in the account (ADR-0100). */
export interface ComputerConflictSnapshot {
  readonly kind: "listedTwice" | "notInAccount";
  /** Empty when the other Sigo left the account in the meantime, like its generation. */
  readonly otherName: string;
  readonly otherGeneration: string;
  readonly otherOnline: boolean;
  /** This computer was in the account until the other one took its place. */
  readonly replaced: boolean;
  /** Signing in on this computer found it. */
  readonly atSignIn: boolean;
}

export interface TakePlaceResult {
  /** `changed`: another link has the place now, and it is named here. `full`: the account has no room. */
  readonly outcome: "done" | "changed" | "full" | "failed";
  readonly otherName: string;
  readonly otherGeneration: string;
}

export interface ComputersSnapshot {
  readonly signedIn: boolean;
  /** `computers` is what the Account's Service answered, not the state before its answer. */
  readonly listed: boolean;
  readonly quota: number;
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
  /** Development instances that a release build lists in Settings > Devices and nowhere else. */
  readonly settingsOnly: readonly ComputerEntrySnapshot[];
  readonly inbox: readonly ComputerInboxEntrySnapshot[];
  readonly conflict?: ComputerConflictSnapshot | null;
  readonly revision: number;
}

export interface SigoComputersModule {
  snapshot(): Promise<Accessor<ComputersSnapshot>>;
  refresh(): Promise<ComputersSnapshot>;
  retryComputer(environmentId: string): Promise<ComputersSnapshot>;
  /** `replaces` is the generation that the person agreed to replace, or empty when the place is free. */
  takeAccountPlace(replaces: string): Promise<TakePlaceResult>;
  requestRemoveComputer(environmentId: string): Promise<ComputersSnapshot>;
  cancelRemoveComputer(): Promise<ComputersSnapshot>;
  confirmRemoveComputer(environmentId: string): Promise<ComputersSnapshot>;
  /** Dials a machine again; rejects with the reason when it stays away. */
  reconnectMachine(environmentId: string, machineId: string): Promise<void>;
  /** Forgets a machine; its programs keep running there. */
  removeMachine(environmentId: string, machineId: string): Promise<void>;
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
  /** Hidden Scratch has an active foreground process (Create/View menu status). */
  readonly statusDot: boolean;
  readonly generation: number;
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
  readonly settingsRequest: number;
  readonly scratchOpen: boolean;
  readonly newTerminalDialogOpen: boolean;
  readonly newTerminalTargetSpaceId: string;
  readonly diagnosticOpen: boolean;
  readonly diagnosticFocused: boolean;
  readonly diagnosticContext: string;
  readonly diagnosticLastChord: string;
  readonly diagnosticLastOwner: string;
  readonly diagnosticLastAction: string;
  readonly diagnosticLastExecutable: boolean;
  readonly menuGeneration: number;
  readonly menuItems: readonly NativeMenuItemVm[];
  readonly keymapRevision: number;
  readonly registeredBindings: readonly RegisteredKeyBindingVm[];
  readonly terminalPassChords: readonly string[];
  readonly lastCommandAction: string;
  readonly lastCommandOutcome: string;
  readonly commandDispatchCount: number;
  readonly revision: number;
}

export interface TerminalCommandRequest {
  readonly sequence: number;
  readonly action: string;
}

export interface TerminalCommandQueue {
  readonly requests: readonly TerminalCommandRequest[];
}

export interface SigoShortcutsModule {
  snapshot(): Promise<Accessor<ShortcutsSnapshot>>;
  terminalCommands(): Promise<Accessor<TerminalCommandQueue>>;
  ackTerminalCommands(sequence: number): void;
  savePreferences(preferencesJson: string): Promise<ShortcutsSnapshot>;
  exportPreferences(path: string): Promise<void>;
  resetAll(): Promise<ShortcutsSnapshot>;
  savePaletteMemory(memoryJson: string): Promise<ShortcutsSnapshot>;
  savePaletteFavorites(favoritesJson: string): Promise<ShortcutsSnapshot>;
  syncRuntimeBindings(payloadJson: string): Promise<ShortcutsSnapshot>;
  syncPaletteState(updateJson: string): Promise<ShortcutsSnapshot>;
  setSettingsState(open: boolean, section: string): Promise<ShortcutsSnapshot>;
  syncDiagnosticState(updateJson: string): Promise<ShortcutsSnapshot>;
  openPalette(scope: string, restorePaneId: string): Promise<ShortcutsSnapshot>;
  closePalette(): Promise<ShortcutsSnapshot>;
  setNewTerminalDialogState(open: boolean, targetSpaceId: string): Promise<ShortcutsSnapshot>;
  toggleScratch(): Promise<ShortcutsSnapshot>;
  recordSpaceVisit(spaceId: string): Promise<void>;
  focusTerminalPane(paneId: string): Promise<void>;
}

export interface MenuSelectionRequest {
  readonly revision: number;
  readonly menuId?: string | null;
  readonly itemId?: string | null;
}

export interface SigoMenuProbeModule {
  pendingSelection(): Promise<Accessor<MenuSelectionRequest>>;
  recordPopup(payloadJson: string): number;
  recordAlert(title: string, description: string): void;
  markClosed(): number;
  snapshotJson(): string;
  ackSelection(revision: number): void;
}

export interface SigoNativeMetricsModule {
  recordTrayCommit(signatureJson: string): boolean;
  snapshotJson(): string;
}

export interface WindowLifecycleSnapshot {
  readonly open: boolean;
  readonly releases: number;
  readonly reopens: number;
  readonly activeWork: readonly string[];
}

export interface SigoWindowModule {
  open(): Promise<Accessor<boolean>>;
  setOpen(open: boolean): WindowLifecycleSnapshot;
  lifecycle(): WindowLifecycleSnapshot;
}
