import { useState, type FocusEvent, type RefObject } from "react";

import { useTaskMoveFocus } from "./task-keyboard-feedback.tsx";

/** Gives a card of a Kanban the focus after its column drew it again, which can be far down a long column. */
export function useTaskCardFocus(board: RefObject<HTMLElement | null>) {
  const [target, setTarget] = useState<{ readonly columnId: string; readonly taskId: string }>();
  const restoreFocus = useTaskMoveFocus(board);
  return {
    /** The card that waits for the focus. Its column has to bring it into view. */
    target,
    move: (card: {
      readonly id: string;
      readonly columnId: string;
      readonly task: { readonly id: string };
    }) => {
      const taskId = card.task.id;
      setTarget({ columnId: card.columnId, taskId });
      restoreFocus({ occurrence: card.id, taskId });
    },
    onFocusCapture: (event: FocusEvent<HTMLElement>) => {
      const card = event.target.closest<HTMLElement>("[data-task-board-card]");
      if (target && card?.dataset["taskId"] === target.taskId) setTarget(undefined);
    },
  };
}
