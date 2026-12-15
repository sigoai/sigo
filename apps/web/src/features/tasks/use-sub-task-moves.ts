import { runCommand } from "@sigo/commands";
import type { MoveTaskPositionInput, TaskRow } from "@sigo/tasks/contract";
import { useRef, useState, type DragEvent, type KeyboardEvent } from "react";

import { WORKBENCH_COMMANDS } from "../workbench/workbench-commands.ts";
import { taskSubtreeIds } from "./task-detail-tree.ts";
import { isAppleTaskKeyboard, isTaskComposingKey } from "./task-undo-stack.ts";

type DropPosition = "before" | "inside" | "after";
const DRAG_MIME = "application/x-sigo-sub-task";
const EDGE_DROP_RATIO = 0.25;

type ChildrenByParent = ReadonlyMap<string, readonly TaskRow[]>;

function dropPosition(event: DragEvent<HTMLElement>): DropPosition {
  const { top, height } = event.currentTarget.getBoundingClientRect();
  const ratio = height > 0 ? (event.clientY - top) / height : 0.5;
  if (ratio < EDGE_DROP_RATIO) return "before";
  if (ratio > 1 - EDGE_DROP_RATIO) return "after";
  return "inside";
}

function moveRelativeTo(
  source: TaskRow,
  target: TaskRow,
  position: DropPosition,
  childrenByParent: ChildrenByParent,
): MoveTaskPositionInput | null {
  if (source.id === target.id) return null;
  if (position === "inside") {
    return { ids: [source.id], parentTaskId: target.id };
  }
  const parentTaskId = target.parentTaskId;
  if (parentTaskId === null) return null;
  const siblings = childrenByParent.get(parentTaskId) ?? [];
  const otherRows = siblings.filter(({ id }) => id !== source.id);
  const index = otherRows.findIndex(({ id }) => id === target.id);
  if (index < 0) return null;
  const insertAt = index + Number(position === "after");
  if (parentTaskId === source.parentTaskId && siblings[insertAt]?.id === source.id) return null;
  const beforeTaskId = otherRows[insertAt]?.id;
  return { ids: [source.id], parentTaskId, ...(beforeTaskId && { beforeTaskId }) };
}

export function useSubTaskMoves({
  childrenByParent,
  visibleRows,
  moveTask,
  expand,
}: {
  readonly childrenByParent: ChildrenByParent;
  readonly visibleRows: readonly { row: TaskRow; depth: number }[];
  readonly moveTask?: ((input: MoveTaskPositionInput) => void) | undefined;
  readonly expand: (id: string) => void;
}) {
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ readonly id: string; readonly position: DropPosition } | null>(
    null,
  );
  const [announcement, setAnnouncement] = useState("");
  const drag = useRef<{ readonly task: TaskRow; readonly subtree: ReadonlySet<string> } | null>(
    null,
  );
  const visibleIds = new Set(visibleRows.map(({ row }) => row.id));
  const afterMarkerId =
    drop?.position === "after" ? getAfterMarkerId(visibleRows, drop.id) : undefined;

  function clearDrag() {
    drag.current = null;
    setDraggedId(null);
    setDrop(null);
  }

  function beginDrag(event: DragEvent<HTMLSpanElement>, task: TaskRow) {
    if (!moveTask) return;
    drag.current = { task, subtree: taskSubtreeIds(task.id, childrenByParent) };
    setDraggedId(task.id);
    setDrop(null);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(DRAG_MIME, task.id);
    const row = event.currentTarget.closest('[data-slot="sub-task-row"]');
    if (row) {
      const bounds = row.getBoundingClientRect();
      event.dataTransfer.setDragImage(row, event.clientX - bounds.left, event.clientY - bounds.top);
    }
  }

  function dragOver(event: DragEvent<HTMLElement>, target: TaskRow) {
    if (!moveTask || !drag.current) return;
    event.preventDefault();
    const source = drag.current;
    const position = dropPosition(event);
    if (
      source.subtree.has(target.id) ||
      !moveRelativeTo(source.task, target, position, childrenByParent)
    ) {
      event.dataTransfer.dropEffect = "none";
      setDrop(null);
      return;
    }
    event.dataTransfer.dropEffect = "move";
    setDrop((previous) =>
      previous?.id === target.id && previous.position === position
        ? previous
        : { id: target.id, position },
    );
  }

  function dropOnRow(event: DragEvent<HTMLElement>, target: TaskRow) {
    if (!moveTask || !drag.current) return;
    event.preventDefault();
    const source = drag.current;
    clearDrag();
    if (source.subtree.has(target.id) || event.dataTransfer.getData(DRAG_MIME) !== source.task.id)
      return;
    const position = dropPosition(event);
    const input = moveRelativeTo(source.task, target, position, childrenByParent);
    if (input) {
      if (position === "inside") expand(target.id);
      moveTask(input);
    }
  }

  function changeSiblingOrder(event: KeyboardEvent<HTMLElement>, task: TaskRow) {
    if (!moveTask || event.defaultPrevented || isTaskComposingKey(event.nativeEvent)) return;
    if (!event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return;
    const up = event.key === "ArrowUp";
    if (!up && event.key !== "ArrowDown") return;
    event.preventDefault();
    event.stopPropagation();
    const focused = document.activeElement;
    const row = event.currentTarget;
    runCommand(WORKBENCH_COMMANDS, up ? "move-sub-task-up" : "move-sub-task-down", {
      platform: isAppleTaskKeyboard ? "macos" : "linux",
      botsHidden: false,
      handler: () => undefined,
      localComputer: false,
      moveFocusedSubTask: (direction) => {
        const allSiblings = childrenByParent.get(task.parentTaskId ?? "") ?? [];
        const siblings = allSiblings.filter(({ id }) => visibleIds.has(id));
        const current = siblings.findIndex(({ id }) => id === task.id);
        const next = current + direction;
        const target = siblings[next];
        if (!target) return;
        const input = moveRelativeTo(task, target, up ? "before" : "after", childrenByParent);
        if (!input) return;
        moveTask(input);
        setAnnouncement(`${task.title} moved to position ${next + 1} of ${siblings.length}.`);
        requestAnimationFrame(() => {
          if (
            focused instanceof HTMLElement &&
            row.contains(focused) &&
            document.activeElement === document.body
          ) {
            focused.focus({ preventScroll: true });
          }
        });
      },
    });
  }

  return {
    announcement,
    forRow: (task: TaskRow) =>
      moveTask
        ? {
            dragged: draggedId === task.id,
            dropPosition: drop?.id === task.id ? drop.position : undefined,
            afterMarker: afterMarkerId === task.id,
            onDragStart: (event: DragEvent<HTMLSpanElement>) => beginDrag(event, task),
            onDragEnd: clearDrag,
            onDragOver: (event: DragEvent<HTMLElement>) => dragOver(event, task),
            onDragLeave: (event: DragEvent<HTMLElement>) => {
              if (
                event.relatedTarget instanceof Node &&
                event.currentTarget.contains(event.relatedTarget)
              )
                return;
              setDrop((previous) => (previous?.id === task.id ? null : previous));
            },
            onDrop: (event: DragEvent<HTMLElement>) => dropOnRow(event, task),
            onKeyDown: (event: KeyboardEvent<HTMLElement>) => changeSiblingOrder(event, task),
          }
        : undefined,
  };
}

function getAfterMarkerId(
  rows: readonly { row: TaskRow; depth: number }[],
  targetId: string,
): string {
  const index = rows.findIndex(({ row }) => row.id === targetId);
  const target = rows[index];
  if (!target) return targetId;
  let markerId = targetId;
  for (let i = index + 1; i < rows.length; i += 1) {
    const descendant = rows[i];
    if (!descendant || descendant.depth <= target.depth) break;
    markerId = descendant.row.id;
  }
  return markerId;
}

export type SubTaskRowMove = NonNullable<ReturnType<ReturnType<typeof useSubTaskMoves>["forRow"]>>;
