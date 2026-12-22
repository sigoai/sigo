/**
 * Window chrome projection slice types (`SigoProjection.windowChrome()`).
 *
 * Ownership: `SIGO-1104` (persistent DeskShell window chrome).
 */
export interface WindowChromeSliceVm {
  readonly windowTitle: string;
  readonly activeEnvironmentId: string;
  readonly activeComputerName: string;
  readonly activeSpaceId: string;
  readonly activeSpaceName: string;
  readonly activeTabId: string;
  readonly activePaneId: string;
  readonly connectionState: string;
  readonly directoryFreshness: string;
  readonly viewerPresence: string;
  readonly reducedMotion: boolean;
  readonly signedIn: boolean;
  readonly computerFilter: string;
  readonly themePreference: string;
  readonly theme: string;
  readonly density: string;
}
