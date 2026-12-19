import { runCommand } from "@sigo/commands";
import type { MoveTaskPositionInput, TaskRow } from "@sigo/tasks/contract";
import { useState, type KeyboardEvent } from "react";

import { useRowReordering } from "../../ui/use-row-reordering.ts";
import { WORKBENCH_COMMANDS } from "../workbench/workbench-commands.ts";
import { isAppleTaskKeyboard, isTaskComposingKey } from "./task-undo-stack.ts";

type ChildrenByParent = ReadonlyMap<string, readonly TaskRow[]>;

function moveRelativeTo(
  source: TaskRow,
  target: TaskRow,
  childrenByParent: ChildrenByParent,
): MoveTaskPositionInput | null {
  if (source.id === target.id || source.parentTaskId !== target.parentTaskId) return null;
  const parentTaskId = source.parentTaskId;
  if (parentTaskId === null) return null;
  const siblings = childrenByParent.get(parentTaskId) ?? [];
  const sourceIndex = siblings.findIndex(({ id }) => id === source.id);
  const targetIndex = siblings.findIndex(({ id }) => id === target.id);
  if (sourceIndex < 0 || targetIndex < 0) return null;
  const otherRows = siblings.filter(({ id }) => id !== source.id);
  const beforeTaskId = otherRows[targetIndex]?.id;
  return { ids: [source.id], parentTaskId, ...(beforeTaskId && { beforeTaskId }) };
}

export function useSubTaskMoves({
  childrenByParent,
  visibleRows,
  moveTask,
}: {
  readonly childrenByParent: ChildrenByParent;
  readonly visibleRows: readonly { row: TaskRow; depth: number }[];
  readonly moveTask?: ((input: MoveTaskPositionInput) => void) | undefined;
}) {
  const [announcement, setAnnouncement] = useState("");
  const visibleIds = new Set(visibleRows.map(({ row }) => row.id));
  const reorder = useRowReordering({
    rows: visibleRows.map(({ row }) => ({
      id: row.id,
      name: row.title,
      group: row.parentTaskId,
    })),
    onCommit: (sourceId, targetId) => {
      const source = visibleRows.find(({ row }) => row.id === sourceId)?.row;
      const target = visibleRows.find(({ row }) => row.id === targetId)?.row;
      if (!source || !target) return;
      const input = moveRelativeTo(source, target, childrenByParent);
      if (input) moveTask?.(input);
    },
  });
  const afterMarkerId =
    reorder.targetId && reorder.position === "after"
      ? getAfterMarkerId(visibleRows, reorder.targetId)
      : undefined;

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
        const input = moveRelativeTo(task, target, childrenByParent);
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
    surface: reorder,
    announcement: announcement || reorder.announcement,
    forRow: (task: TaskRow) =>
      moveTask
        ? {
            keyboardLifted: reorder.keyboard && reorder.sourceId === task.id,
            dropPosition: reorder.targetId === task.id ? reorder.position : undefined,
            afterMarker: afterMarkerId === task.id,
            onBlur: () => reorder.onBlur(task.id),
            onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
              if (
                event.target instanceof Element &&
                event.target.closest("[data-drag-handle],[data-sub-task-title]")
              ) {
                setAnnouncement("");
                reorder.onKeyDown(event, task.id);
              }
              changeSiblingOrder(event, task);
            },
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
