import { useStore } from "@sigo/state/react";
import type { TaskMatch, TaskRow } from "@sigo/tasks/contract";
import { useImperativeHandle, type Ref, type RefObject } from "react";

import type { BoardTaskOccurrence } from "./task-board-selection.ts";
import type { TaskFindResults } from "./task-find-field.tsx";
import { useTaskListRowState, type TaskListRowState } from "./task-list-row-state.ts";

export interface TaskBoardFind {
  /** Empty while there is nothing to look for. */
  readonly text: string;
  /** The Task whose number is the text. Return opens it also where a folded column hides its card. */
  readonly exact: TaskRow | undefined;
  readonly rowState: TaskListRowState;
  readonly results: Ref<TaskFindResults>;
  readonly matchOf: ((task: TaskRow) => TaskMatch | null) | undefined;
}

/**
 * The active result of `Find in view` on a Kanban: the one that was moved to, the Task whose number is the text, or the
 * first card. The arrows go through the cards of the open columns, from left to right and down each column.
 */
export function useTaskBoardFind(
  find: TaskBoardFind | undefined,
  cards: readonly BoardTaskOccurrence[],
  {
    board,
    focusCard,
    onOpenTask,
  }: {
    readonly board: RefObject<HTMLElement | null>;
    /** Brings a card into view and focuses it, also when its column draws it again. */
    readonly focusCard: (card: BoardTaskOccurrence) => void;
    readonly onOpenTask: (task: TaskRow) => void;
  },
): BoardTaskOccurrence | undefined {
  const ownRows = useTaskListRowState();
  const text = find?.text ?? "";
  const rowState = find?.rowState ?? ownRows;
  const selected = useStore(rowState.store, (state) => state.selected);
  const active = text
    ? cards.find(
        selected === null
          ? ({ task }) => !find?.exact || task.id === find.exact.id
          : ({ id }) => id === selected,
      )
    : undefined;
  useImperativeHandle(find?.results, () => ({
    step(delta) {
      const index = cards.findIndex(({ id }) => id === active?.id);
      const next = index < 0 ? cards[0] : cards[index + delta];
      if (next) rowState.selectFromKeyboard(next.id);
    },
    open() {
      const task = active?.task ?? (selected === null ? find?.exact : undefined);
      if (task) onOpenTask(task);
    },
    focus() {
      if (active) focusCard(active);
      else board.current?.focus({ preventScroll: true });
    },
  }));
  return active;
}
