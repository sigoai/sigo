export interface ResumeFrame {
  readonly png: Uint8Array;
  readonly tab: string | undefined;
  show(): void;
}

/** Mutable resume/install state shared by the window and update IPC handlers. */
export interface UpdateUiState {
  resumeTab: string | undefined;
  resumeFrame: ResumeFrame | undefined;
  installedReleaseNotes: string | undefined;
}
