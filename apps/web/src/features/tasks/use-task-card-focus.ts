import type { RefObject } from "react";

import { useTaskMoveFocus } from "./task-keyboard-feedback.tsx";

/** Gives a card of a Kanban the focus after its column drew it again, which can be far down a long column. */
export function useTaskCardFocus(board: RefObject<HTMLElement | null>) {
  const { pending, moveFocus } = useTaskMoveFocus<{
    readonly occurrence: string;
    readonly taskId: string;
    readonly columnId: string;
  }>(board);
  return {
    /** The card that waits for the focus. Its column has to bring it into view. */
    target: pending,
    move: (card: {
      readonly id: string;
      readonly columnId: string;
      readonly task: { readonly id: string };
    }) => moveFocus({ occurrence: card.id, taskId: card.task.id, columnId: card.columnId }),
  };
}
