import type { Accessor } from "nsh";
import type { LayoutShellSnapshot, WebSurfaceSnapshot } from "sigo-native";

import { readyExplainerOn } from "../explainer-ready/ready-explainers.ts";
import {
  type DesktopCommandContext,
  NO_RIGHT_PANEL,
  type RightPanelInFront,
  taskListInFront,
} from "../shortcuts/index.ts";

/** What the palette needs to say which commands can run now, and what they are called. */
export interface PaletteCommandSources {
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly sidebarCollapsed?: Accessor<boolean>;
  readonly rightPanel?: Accessor<RightPanelInFront>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
}

export function paletteCommandContext(sources: PaletteCommandSources): DesktopCommandContext {
  const layout = sources.layout?.();
  return {
    layout,
    sidebarCollapsed: Boolean(sources.sidebarCollapsed?.()),
    rightPanel: sources.rightPanel?.() ?? NO_RIGHT_PANEL,
    explainerReady: readyExplainerOn(layout?.focusedPaneId ?? "") !== undefined,
    taskListInFront: taskListInFront(sources.webSurface?.()),
  };
}
