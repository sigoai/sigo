import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, type RefObject } from "react";

import { useRem, useRemeasureOnRem } from "../../ui/hooks/use-rem.ts";
import {
  buildFallbackVirtualRows,
  itemRowHeight,
  taskOccurrence,
  virtualItemKey,
  type VirtualListItem,
} from "./task-list-items.ts";

export function useTaskListVirtualizer(
  flatItems: readonly VirtualListItem[],
  spareRows: number,
  scrollRef: RefObject<HTMLElement | null>,
) {
  const rem = useRem();
  // TanStack Virtual caches measurements using the identity of these callbacks.
  const getItemKey = useCallback(
    (index: number) => {
      const item = flatItems[index];
      return item ? virtualItemKey(item, index) : index;
    },
    [flatItems],
  );
  const estimateSize = useCallback(
    (index: number) => itemRowHeight(flatItems[index], rem),
    [flatItems, rem],
  );
  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual useVirtualizer returns non-memoizable helpers and is not passed to memoized children
  const virtualizer = useVirtualizer({
    count: flatItems.length,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize,
    overscan: spareRows,
    // The room above the first row, which TanStack Virtual does not know of.
    scrollPaddingEnd: rem / 8,
    initialRect: { width: 960, height: 640 },
  });
  useRemeasureOnRem(virtualizer, rem);

  function scrollToTask(taskId: string) {
    const flatIndex = flatItems.findIndex(
      (item) => item.kind === "task" && taskOccurrence(item) === taskId,
    );
    // The header of the first group comes into view with its first row.
    if (flatIndex === 1) virtualizer.scrollToOffset(0);
    else if (flatIndex >= 0) {
      virtualizer.scrollToIndex(flatIndex, { align: "auto" });
    }
  }

  const measuredRows = virtualizer.getVirtualItems();
  const fallback =
    measuredRows.length === 0 && flatItems.length > 0
      ? buildFallbackVirtualRows(flatItems, 40, rem)
      : null;
  const virtualRows = fallback ? fallback.rows : measuredRows;
  const totalHeight = fallback ? fallback.totalHeight : virtualizer.getTotalSize();

  return { virtualRows, totalHeight, scrollToTask };
}
