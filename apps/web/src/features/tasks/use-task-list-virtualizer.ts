import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useRef } from "react";

import {
  buildFallbackVirtualRows,
  itemRowHeight,
  taskOccurrence,
  virtualItemKey,
  type VirtualListItem,
} from "./task-list-items.ts";

export function useTaskListVirtualizer(
  flatItems: readonly VirtualListItem[],
  groupedByLabel: boolean,
) {
  const scrollRef = useRef<HTMLDivElement>(null);
  // TanStack Virtual caches measurements using the identity of these callbacks.
  const getItemKey = useCallback(
    (index: number) => {
      const item = flatItems[index];
      return item ? virtualItemKey(item, index) : index;
    },
    [flatItems],
  );
  const estimateSize = useCallback((index: number) => itemRowHeight(flatItems[index]), [flatItems]);
  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual useVirtualizer returns non-memoizable helpers and is not passed to memoized children
  const virtualizer = useVirtualizer({
    count: flatItems.length,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize,
    overscan: groupedByLabel ? 3 : 12,
    initialRect: { width: 960, height: 640 },
  });

  function scrollToTask(taskId: string) {
    const flatIndex = flatItems.findIndex(
      (item) => item.kind === "task" && taskOccurrence(item) === taskId,
    );
    if (flatIndex >= 0) {
      virtualizer.scrollToIndex(flatIndex, { align: "auto" });
    }
  }

  const measuredRows = virtualizer.getVirtualItems();
  const fallback =
    measuredRows.length === 0 && flatItems.length > 0
      ? buildFallbackVirtualRows(flatItems, 40)
      : null;
  const virtualRows = fallback ? fallback.rows : measuredRows;
  const totalCanvasHeight = fallback ? fallback.totalHeight : virtualizer.getTotalSize();

  return { canvas: { scrollRef, totalCanvasHeight, virtualRows, flatItems }, scrollToTask };
}
