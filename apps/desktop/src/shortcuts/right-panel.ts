import type { RightPanelSurface } from "@sigo/commands";
import type { LayoutShellSnapshot, WebSurfaceSnapshot } from "sigo-native";

/** What is at the right edge of the page in front, for the one command that shows and hides it. */
export interface RightPanelInFront {
  readonly surface: RightPanelSurface;
  readonly open: boolean;
}

export const NO_RIGHT_PANEL: RightPanelInFront = { surface: "none", open: false };

/**
 * A page in front brings its own panel or has none: Files belongs to the terminals behind it. That
 * holds for New Bot too, which covers the whole window (decision 0203).
 */
export function rightPanelInFront(
  webSurface: WebSurfaceSnapshot | undefined,
  layout: LayoutShellSnapshot | undefined,
  filesOpen: boolean,
): RightPanelInFront {
  if (webSurface?.presentation.kind === "page") {
    const { kind } = webSurface.rightPanel;
    if (kind === "none") return NO_RIGHT_PANEL;
    return { surface: "bot-home", open: kind === "botHomeOpen" };
  }
  // A Space without terminals has no Files card. One on a computer that is away keeps its files.
  const hasFiles =
    !layout || (layout.activeSpaceId.length > 0 && (layout.tabs.length > 0 || !layout.connected));
  return hasFiles ? { surface: "files", open: filesOpen } : NO_RIGHT_PANEL;
}
