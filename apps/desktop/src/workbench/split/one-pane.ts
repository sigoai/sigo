import { type Accessor, computed } from "nsh";
import type { LayoutShellSnapshot } from "sigo-native";

import type { TuckedPane } from "../chrome/PaneTitleRow.tsx";

/**
 * Which pane shows when only one does, because of `Only this one` or a window that is too narrow
 * for a split (rule M15), and the ones that are away meanwhile.
 */
export function createOnePane(
  layout: Accessor<LayoutShellSnapshot>,
  narrow: Accessor<boolean> | undefined,
) {
  /** The one pane of a narrow window, or empty while the split shows. */
  const onlyPaneId = computed(() => {
    const { zoomedPaneId, focusedPaneId, stagePanes } = layout();
    if (!narrow?.() || zoomedPaneId || stagePanes.length < 2) return "";
    const focused = stagePanes.find((pane) => pane.paneId === focusedPaneId) ?? stagePanes[0];
    return focused?.paneId ?? "";
  });
  const tucked = computed<readonly TuckedPane[]>(() => {
    const { zoomedPaneId, panes } = layout();
    const shown = zoomedPaneId || onlyPaneId();
    if (!shown) return [];
    return panes
      .filter((pane) => pane.paneId !== shown)
      .map(({ paneId, title }) => ({ paneId, title }));
  });
  return { onlyPaneId, tucked };
}
