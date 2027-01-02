import type { TaskRow } from "@sigo/tasks/contract";
import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";

import type { TaskFindFieldProps, TaskFindResults } from "./task-find-field.tsx";
import type { TaskListCanvasHandle } from "./task-list-canvas.tsx";
import { taskOccurrence } from "./task-list-items.ts";
import type { TaskListRowState } from "./task-list-row-state.ts";
import type { TaskBoardFind } from "./use-task-board-find.ts";
import type { FoundTasks } from "./use-task-find-query.ts";
import type { TaskFind } from "./use-task-find.ts";
import type { useTaskListRows } from "./use-task-list-rows.ts";

/** Connects the field of `Find in view` to the active result of the List or the Kanban below it. */
export function useTaskFindResults({
  find,
  found,
  rows: { flatItems, getRowOrder, resolveActive },
  rowState,
  canvas,
  isBoard,
  onOpenTask,
}: {
  readonly find: TaskFind;
  readonly found: FoundTasks | undefined;
  readonly rows: ReturnType<typeof useTaskListRows>;
  readonly rowState: TaskListRowState;
  readonly canvas: RefObject<TaskListCanvasHandle | null>;
  readonly isBoard: boolean;
  readonly onOpenTask: (task: TaskRow) => void;
}): { readonly field: TaskFindFieldProps; readonly board: TaskBoardFind } {
  const board = useRef<TaskFindResults>(null);
  const active = () => resolveActive(rowState.selected())?.occurrence;
  const list: TaskFindResults = {
    step(delta) {
      const { visibleOccurrences } = getRowOrder();
      const index = visibleOccurrences.indexOf(active() ?? "");
      const next = index < 0 ? undefined : visibleOccurrences[index + delta];
      if (next === undefined) return;
      rowState.selectFromKeyboard(next);
      canvas.current?.scrollToTask(next);
    },
    open() {
      const occurrence = active();
      const item = flatItems.find(
        (row) => row.kind === "task" && taskOccurrence(row) === occurrence,
      );
      if (item?.kind === "task") onOpenTask(item.task);
    },
    focus() {
      // The Task that was found stays the active one in the whole list.
      const occurrence = active();
      if (occurrence !== undefined) rowState.selectFromKeyboard(occurrence);
      canvas.current?.focus();
    },
  };
  const results: TaskFindResults = isBoard
    ? {
        step: (delta) => board.current?.step(delta),
        open: () => board.current?.open(),
        focus: () => board.current?.focus(),
      }
    : list;

  const shownText = useRef(find.text);
  const revealActive = useEffectEvent(() => {
    const occurrence = active();
    if (occurrence !== undefined) canvas.current?.scrollToTask(occurrence);
  });
  // The rows for the new text are in the list only now.
  useLayoutEffect(() => {
    if (shownText.current === find.text) return;
    shownText.current = find.text;
    revealActive();
  }, [find.text]);

  return {
    field: {
      text: find.text,
      open: find.open,
      show: find.show,
      setText(text) {
        rowState.reset();
        find.setText(text);
      },
      close() {
        results.focus();
        find.close();
      },
      results,
      count: found && { found: found.ids.size, viewCount: found.viewCount },
    },
    board: { text: found?.text ?? "", rowState, results: board, matchOf: found?.matchOf },
  };
}
