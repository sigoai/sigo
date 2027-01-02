import type { TaskRow, TaskStatusRow } from "@sigo/tasks/contract";

import { nextReview } from "./next-review.ts";
import {
  keepStepButton,
  taskPlaceIn,
  useStepButton,
  useTaskSourceIds,
  type TaskStep,
} from "./task-source-list.ts";

/** The result that is looked at after this one. */
export interface NextReview {
  readonly task: TaskRow;
  /** `J` leads to the same Task. */
  readonly isNextInList: boolean;
}

/** Where a Task is in the list it was opened from, and the way to the ones beside it and to the next result. */
export function useTaskSteps({
  workspaceId,
  taskId,
  rows,
  statuses,
  accountId,
  waitingSince,
  onStepToTask,
}: {
  readonly workspaceId: string;
  readonly taskId: string;
  readonly rows: readonly TaskRow[];
  readonly statuses: readonly TaskStatusRow[];
  readonly accountId: string | null;
  readonly waitingSince: (taskId: string) => number | undefined;
  readonly onStepToTask: (taskKey: string) => void;
}) {
  const listed = useTaskSourceIds(workspaceId);
  const place = listed && taskPlaceIn(listed, taskId, rows);
  const steppedBy = useStepButton(taskId);
  const next = nextReview({ rows, statuses, taskId, accountId, listed, waitingSince });
  function open({ id, identifier }: TaskRow, button: TaskStep | undefined) {
    keepStepButton(id, button);
    onStepToTask(identifier ?? id);
  }
  return {
    header: {
      place,
      /** The button that led to this page. */
      steppedBy,
      onStep(step: TaskStep, fromButton: boolean) {
        const target = place?.[step];
        if (target) open(target, fromButton ? step : undefined);
      },
    },
    next: next && ({ task: next, isNextInList: place?.next?.id === next.id } satisfies NextReview),
    onReviewNext: () => next && open(next, undefined),
  };
}
