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
  readonly panes: readonly PaneSummarySnapshot[];
}

export interface SigoShellModule {
  snapshot(): Promise<Accessor<ShellSnapshot>>;
  dispatch(intentJson: string): Promise<ShellSnapshot>;
  increment(): Promise<ShellSnapshot>;
  runtimeReady(): boolean;
  automationEnabled(): boolean;
}

export const SigoShell: SigoShellModule;
