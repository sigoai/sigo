import type { Accessor } from "./nsh/index.d.ts";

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
}

export interface SigoShellModule {
  snapshot(): Promise<Accessor<ShellSnapshot>>;
  dispatch(intentJson: string): Promise<ShellSnapshot>;
  increment(): Promise<ShellSnapshot>;
  runtimeReady(): boolean;
  automationEnabled(): boolean;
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

export const SigoShell: SigoShellModule;
export const SigoUpdater: SigoUpdaterModule;
