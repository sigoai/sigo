// How the browser window shares its width (rule M15, docs/design/rules/main-window.md). Desktop
// follows the same rule in apps/desktop/src/shell/narrow-window.ts.

/** Below this width one pane is shown, and what opens beside a page lies over it. */
export const ONE_PANE_BELOW_PX = 1080;
/** Below this width the sidebar folds. */
const SIDEBAR_BELOW_PX = 820;

export interface ShellLayout {
  /** `over` lies on the page and closes with a press beside it, `Esc`, or the choice of a row. */
  readonly sidebar: "inline" | "over" | "folded";
  /** The page shows one pane, so it offers no split. */
  readonly onePane: boolean;
}

export function resolveShellLayout({
  width,
  folded,
  drawerOpen,
}: {
  readonly width: number;
  /** The person folded the sidebar of a wide window. */
  readonly folded: boolean;
  /** The person opened the sidebar over the page of a narrow window. */
  readonly drawerOpen: boolean;
}): ShellLayout {
  const onePane = width < ONE_PANE_BELOW_PX;
  if (width < SIDEBAR_BELOW_PX) return { sidebar: drawerOpen ? "over" : "folded", onePane };
  return { sidebar: folded ? "folded" : "inline", onePane };
}
