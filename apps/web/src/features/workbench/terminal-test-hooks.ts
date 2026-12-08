import {
  observeTerminalRendererText,
  readTerminalRendererText,
} from "@sigo/terminal-renderer/client";

// Acceptance hook `window.sigoTerminalScreen.screenText`: reads text drawn by the renderer for a Pane on a canvas
// (rendering happens inside the renderer, so acceptance can no longer intercept fillText). Only present in dev server and test builds (`VITE_SIGO_TEST_HOOKS=1`, `pnpm build:test`);
// folded out in production builds so page scripts cannot read terminal screen text.

let exposed = false;
const hooksEnabled = () => import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1";

/** Pane element -> its local VT screen as published by the parser worker (read now, not at the next frame). */
const screens = new WeakMap<
  Element,
  {
    read: () => { isAlternateScreen(): boolean } | undefined;
    ownsInput: () => boolean;
  }
>();

/**
 * `window.sigoTerminalScreen.alternateScreen`: whether the parser worker's latest screen for the pane containing `element` is the alternate screen
 * (SIGO-364). Shortcut availability reads this state at keydown, ahead of the frame-synced UI, so acceptance waits on it directly.
 */
function terminalScreen(element: Element) {
  for (let at: Element | null = element; at; at = at.parentElement) {
    const read = screens.get(at);
    if (read) return read;
  }
  return undefined;
}

/** Registers a pane's local VT screen for `alternateScreen` (dev server and test builds only). */
export function registerTerminalScreen(
  element: Element,
  read: () => { isAlternateScreen(): boolean } | undefined,
  ownsInput: () => boolean,
): void {
  if (hooksEnabled()) screens.set(element, { read, ownsInput });
}

/** Call on first terminal mount; subsequent calls are no-ops. */
export function exposeTerminalScreenHooks(): void {
  if (exposed) return;
  exposed = true;
  if (!hooksEnabled()) return;
  Object.defineProperty(window, "sigoTerminalScreen", {
    value: {
      screenText: readTerminalRendererText,
      observeText: observeTerminalRendererText,
      alternateScreen: (element: Element) => terminalScreen(element)?.read()?.isAlternateScreen(),
      ownsInput: (element: Element) => terminalScreen(element)?.ownsInput(),
    },
    configurable: true,
  });
}

/**
 * Acceptance hook `window.sigoPanelCommits`: re-render commit count per Tab panel (`space:tab`, SIGO-298).
 * Mounted Tab panels are skipped via memo; switching tabs only increments counts for the outgoing and incoming Tabs.
 * Present only in dev server and test builds.
 */
const panelCommits = new Map<string, number>();

export function countPanelCommit(key: string): void {
  if (!hooksEnabled()) return;
  if (!Reflect.has(window, "sigoPanelCommits"))
    Reflect.set(window, "sigoPanelCommits", panelCommits);
  panelCommits.set(key, (panelCommits.get(key) ?? 0) + 1);
}
