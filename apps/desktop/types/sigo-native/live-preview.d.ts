import type { Accessor } from "nsh";

/** The states of `DeskLivePreview` (Decision 0172). */
export type LivePreviewState =
  | "opening"
  | "slow"
  | "waking"
  | "ready"
  | "reconnecting"
  | "offline"
  | "offlineAtOpen"
  | "serverStopped"
  | "expired"
  | "unavailable";

/** One Live Preview window. It holds no address: only native knows those. */
export interface LivePreviewWindowVm {
  readonly id: string;
  /** Grows when the same preview is opened again. */
  readonly focusRequest: number;
  readonly title: string;
  readonly computer: string;
  /** Empty when the Bot is not known here. */
  readonly bot: string;
  readonly state: LivePreviewState;
  /** `false` in the first moment of a wait, which shows no words. */
  readonly hasWords: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly hasTerminal: boolean;
}

export interface LivePreviewSnapshot {
  readonly windows: readonly LivePreviewWindowVm[];
}

export interface SigoLivePreviewModule {
  snapshot(): Promise<Accessor<LivePreviewSnapshot>>;
  /** Ends the session of a window that the person closed. */
  close(id: string): void;
  tryAgain(id: string): void;
  reload(id: string): void;
  back(id: string): void;
  forward(id: string): void;
  /** Opens the terminal that ran the site in the workbench. */
  openTerminal(id: string): Promise<void>;
  openBot(id: string): Promise<void>;
}
