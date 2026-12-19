import { useCallback, useState, type KeyboardEvent } from "react";

import { useDragItem, useDropTarget, type DragLocation } from "./drag-and-drop.tsx";

interface ReorderRow {
  readonly id: string;
  readonly name: string;
  readonly group: string | null;
}

const targetId = (id: string) => `reorder:${id}`;

export function useReorderRow(id: string, disabled: boolean) {
  const { ref: dragRef, handleRef, isDragSource } = useDragItem(id, disabled);
  const { ref: targetRef } = useDropTarget(targetId(id));
  // React detaches changed callback refs. Preserve the combined DndKit registration across drag-state renders.
  const ref = useCallback(
    (element: HTMLElement | null) => {
      dragRef(element);
      targetRef(element);
    },
    [dragRef, targetRef],
  );
  return {
    ref,
    handleRef,
    isDragSource,
  };
}

export function useRowReordering({
  rows,
  onCommit,
}: {
  readonly rows: readonly ReorderRow[];
  readonly onCommit: (sourceId: string, targetId: string) => void;
}) {
  const [drag, setDrag] = useState<{
    readonly sourceId: string;
    readonly destinationId: string | null;
    readonly keyboard: boolean;
  } | null>(null);
  const [announcement, setAnnouncement] = useState("");

  function siblings(id: string) {
    const source = rows.find((row) => row.id === id);
    return source ? rows.filter((row) => row.group === source.group) : [];
  }

  function destination(location: DragLocation) {
    return (
      siblings(location.sourceId).find(
        (row) => row.id !== location.sourceId && targetId(row.id) === location.targetId,
      )?.id ?? null
    );
  }

  function describe(id: string, at: string) {
    const group = siblings(id);
    return `${group.find((row) => row.id === id)?.name} moved to position ${group.findIndex((row) => row.id === at) + 1} of ${group.length}.`;
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>, id: string) {
    if (
      (event.defaultPrevented && event.key !== "Escape") ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!drag) {
      if (event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      setDrag({ sourceId: id, destinationId: null, keyboard: true });
      setAnnouncement(
        `${rows.find((row) => row.id === id)?.name} lifted. Use arrow keys to move, Enter to drop, or Escape to cancel.`,
      );
      return;
    }
    if (!drag.keyboard || drag.sourceId !== id) return;
    if (event.key === "Tab") {
      setAnnouncement("Move canceled.");
      setDrag(null);
      return;
    }
    if (![" ", "ArrowUp", "ArrowDown", "Enter", "Escape"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === " ") return;
    if (event.key === "Escape" || event.key === "Enter") {
      if (event.key === "Enter" && drag.destinationId) {
        const focused = document.activeElement;
        onCommit(id, drag.destinationId);
        setAnnouncement(describe(id, drag.destinationId));
        requestAnimationFrame(() => {
          if (
            focused instanceof HTMLElement &&
            focused.isConnected &&
            document.activeElement === document.body
          ) {
            focused.focus({ preventScroll: true });
          }
        });
      } else {
        setAnnouncement(event.key === "Escape" ? "Move canceled." : "Dropped in place.");
      }
      setDrag(null);
      return;
    }
    const group = siblings(id);
    const index = group.findIndex((row) => row.id === (drag.destinationId ?? id));
    const next = group[index + (event.key === "ArrowUp" ? -1 : 1)];
    if (!next) return;
    setDrag({ ...drag, destinationId: next.id === id ? null : next.id });
    setAnnouncement(describe(id, next.id));
  }

  const siblingsOfSource = drag ? siblings(drag.sourceId) : [];
  const before =
    siblingsOfSource.findIndex((row) => row.id === drag?.destinationId) <
    siblingsOfSource.findIndex((row) => row.id === drag?.sourceId);
  return {
    announcement,
    sourceId: drag?.sourceId,
    keyboard: drag?.keyboard ?? false,
    targetId: drag?.destinationId,
    position: before ? ("before" as const) : ("after" as const),
    onKeyDown,
    onBlur: (id: string) => {
      if (drag?.keyboard && drag.sourceId === id) {
        setDrag(null);
        setAnnouncement("Move canceled.");
      }
    },
    onStart: (id: string) => setDrag({ sourceId: id, destinationId: null, keyboard: false }),
    onMove: (location: DragLocation) => {
      const next = destination(location);
      setDrag((current) =>
        !current ||
        current.keyboard ||
        current.sourceId !== location.sourceId ||
        current.destinationId === next
          ? current
          : { ...current, destinationId: next },
      );
    },
    onEnd: (location: DragLocation | undefined) => {
      const target = location && destination(location);
      if (location && target) {
        onCommit(location.sourceId, target);
        setAnnouncement(describe(location.sourceId, target));
      }
      setDrag(null);
    },
  };
}
