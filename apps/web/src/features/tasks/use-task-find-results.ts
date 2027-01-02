import type { TaskRow } from "@sigo/tasks/contract";
import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";

import { useSearchEverywhere } from "../shell/browser-palette-context.ts";
import type { TaskFindFieldProps, TaskFindResults } from "./task-find-field.tsx";
import type { TaskFindLineProps } from "./task-find-line.tsx";
import type { TaskListCanvasHandle } from "./task-list-canvas.tsx";
import { taskOccurrence } from "./task-list-items.ts";
import type { TaskListRowState } from "./task-list-row-state.ts";
import type { TaskBoardFind } from "./use-task-board-find.ts";
import type { FoundTasks } from "./use-task-find-query.ts";
import type { TaskFind } from "./use-task-find.ts";
import type { useTaskListRows } from "./use-task-list-rows.ts";
import type { OpenTaskView } from "./use-task-view.ts";

/** Connects the field of `Find in view` to the active result of the List or the Kanban below it. */
export function useTaskFindResults({
  find,
  found,
  rows: { flatItems, getRowOrder, resolveActive },
  rowState,
  canvas,
  isBoard,
  view,
  onOpenTask,
}: {
  readonly find: TaskFind;
  readonly found: FoundTasks | undefined;
  readonly rows: ReturnType<typeof useTaskListRows>;
  readonly rowState: TaskListRowState;
  readonly canvas: RefObject<TaskListCanvasHandle | null>;
  readonly isBoard: boolean;
  readonly view: OpenTaskView;
  readonly onOpenTask: (task: TaskRow) => void;
}): {
  readonly field: TaskFindFieldProps;
  readonly board: TaskBoardFind;
  readonly line: Omit<TaskFindLineProps, "found">;
} {
  const input = useRef<HTMLInputElement>(null);
  const searchEverywhere = useSearchEverywhere();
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

  // The way back from a Task has its own place in the list. A reload and a link begin at the active result.
  const viewId = view.open.id;
  const shown = useRef(view.link?.position ? { viewId, text: find.text } : undefined);
  const revealActive = useEffectEvent(() => {
    const occurrence = active();
    if (occurrence !== undefined) canvas.current?.scrollToTask(occurrence);
  });
  // The rows for the new text are in the list only now.
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = { viewId, text: find.text };
    if (before?.viewId === viewId && before.text === find.text) return;
    // The keys go on from the active Task when the find ends, so it must be in sight then too.
    const ended = before?.viewId === viewId && before.text.trim() !== "";
    if (find.active || ended) revealActive();
  }, [viewId, find.text, find.active]);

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
      input,
      results,
      rowState,
      status:
        found?.nothing ??
        (found ? `${String(found.ids.size)} of ${String(found.viewCount)} Tasks` : ""),
      count: found && { found: found.ids.size, viewCount: found.viewCount },
    },
    // The buttons go away when they are pressed, and the keyboard goes on in the field.
    line: {
      onShowDescriptions() {
        find.showDescriptions();
        input.current?.focus();
      },
      onShowAllTasks() {
        void view.findInAllTasks(find.text);
        input.current?.focus();
      },
      ...(searchEverywhere && {
        onSearchAll() {
          // The palette gives the keyboard back to what has it now.
          input.current?.focus();
          searchEverywhere(find.text.trim());
        },
      }),
    },
    board: {
      text: found?.text ?? "",
      exact: found?.exact,
      rowState,
      results: board,
      matchOf: found?.matchOf,
    },
  };
}
