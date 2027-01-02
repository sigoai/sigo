import { useStore } from "@sigo/state/react";
import type { TaskMatch, TaskRow } from "@sigo/tasks/contract";
import { useEffect, useImperativeHandle, type Ref, type RefObject } from "react";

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
  /** Hears whether a card is the active result. */
  readonly onActive: (hasActive: boolean) => void;
  readonly matchOf: ((task: TaskRow) => TaskMatch | null) | undefined;
}

/**
 * The active result of `Find in view` on a Kanban: the one that was moved to, the Task whose number is the text, or the
 * first card. The arrows go through the cards of the open columns, from left to right and down each column.
 */
export function useTaskBoardFind(
  find: TaskBoardFind | undefined,
  cards: readonly BoardTaskOccurrence[],
  board: RefObject<HTMLElement | null>,
  onOpenTask: (task: TaskRow) => void,
): BoardTaskOccurrence | undefined {
  const ownRows = useTaskListRowState();
  const text = find?.text ?? "";
  const rowState = find?.rowState ?? ownRows;
  const selected = useStore(rowState.store, (state) => state.selected);
  const active = text
    ? (cards.find(({ id }) => id === selected) ??
      (find?.exact ? cards.find(({ task }) => task.id === find.exact?.id) : cards[0]))
    : undefined;
  const onActive = find?.onActive;
  const hasActive = active !== undefined;
  useEffect(() => onActive?.(hasActive), [onActive, hasActive]);
  useImperativeHandle(find?.results, () => ({
    step(delta) {
      const index = cards.findIndex(({ id }) => id === active?.id);
      const next = index < 0 ? cards[0] : cards[index + delta];
      if (next) rowState.selectFromKeyboard(next.id);
    },
    open() {
      const task = active?.task ?? find?.exact;
      if (task) onOpenTask(task);
    },
    focus() {
      const links = board.current?.querySelectorAll<HTMLElement>("[data-task-move-focus]") ?? [];
      const card = [...links].find(({ dataset }) => dataset["taskMoveFocus"] === active?.id);
      (card ?? board.current)?.focus({ preventScroll: true });
    },
  }));
  return active;
}
