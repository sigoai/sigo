import type { TaskRow } from "@sigo/tasks/contract";
import { useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { useSearchEverywhere } from "../shell/browser-palette-context.ts";
import type { TaskFindFieldProps, TaskFindResults } from "./task-find-field.tsx";
import type { TaskFindLineProps } from "./task-find-line.tsx";
import type { TaskListCanvasHandle } from "./task-list-canvas.tsx";
import { taskOccurrence } from "./task-list-items.ts";
import type { TaskListRowState } from "./task-list-row-state.ts";
import type { TaskBoardFind } from "./use-task-board-find.ts";
import { isTaskNumber, type FoundTasks } from "./use-task-find-query.ts";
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
  const [boardHasActive, setBoardHasActive] = useState(false);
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
  const showing = `${view.open.id}:${find.text}`;
  const shown = useRef(view.link?.position ? showing : "");
  const revealActive = useEffectEvent(() => {
    const occurrence = active();
    if (occurrence !== undefined) canvas.current?.scrollToTask(occurrence);
  });
  // The rows for the new text are in the list only now.
  useLayoutEffect(() => {
    if (shown.current === showing) return;
    shown.current = showing;
    if (find.active) revealActive();
  }, [showing, find.active]);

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
      hasActive: isBoard ? boardHasActive : Boolean(found?.ids.size),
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
      exact:
        isBoard && found
          ? found.groups
              .flatMap(({ tasks }) => tasks)
              .find((task) => isTaskNumber(found.text, task))
          : undefined,
      rowState,
      results: board,
      onActive: setBoardHasActive,
      matchOf: found?.matchOf,
    },
  };
}
