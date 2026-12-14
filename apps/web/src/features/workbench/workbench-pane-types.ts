import type { RepositoryProjection } from "@sigo/environment/contract";
import type { LayoutNode } from "@sigo/layout/contract";

import type { PaneDragController } from "./use-pane-drag.ts";
import type { PaneActions } from "./workbench-tab-panel.tsx";

// Props for one terminal Pane card.

export type Machine = NonNullable<
  import("@sigo/terminals/contract").TerminalDirectory["cores"][number]["machine"]
>;

export interface WorkbenchPaneProps {
  viewportKey: string;
  root: LayoutNode;
  node: LayoutNode;
  environmentId: string;
  coreId: string;
  address: string;
  spaceId: string;
  tabId: string;
  /** Passed only when the Pane belongs to an `hc machine` target, for single-target disconnect isolation and independent recovery reattach. */
  machine: Machine | undefined;
  machineRecoveries: number;
  /** Projection of the current Space's repository; supplies Worktree for the subtitle and upcoming F5 data. */
  repository: RepositoryProjection | undefined;
  focused: boolean;
  /** True when this pane is the sole visible pane on the tab stage (single-pane tab or zoomed pane, decision 0138). */
  solo?: boolean | undefined;
  visible: boolean;
  computerActive: boolean;
  presented: boolean;
  expanded: boolean;
  zoomDisabled: boolean;
  canDrag: boolean;
  dragging: boolean;
  onStartDrag: PaneDragController["startDrag"];
  resizeVisible: boolean;
  resizeDisabled: boolean;
  closeDisabled: boolean;
  actions: PaneActions;
}
