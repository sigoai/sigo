import type { TaskRow } from "@sigo/tasks/contract";

import { keepStepButton, useStepButton, useTaskPlace, type TaskStep } from "./task-source-list.ts";

/** Where a Task is in the list it was opened from, and the way to the ones beside it. */
export function useTaskSteps({
  workspaceId,
  taskId,
  rows,
  onStepToTask,
}: {
  readonly workspaceId: string;
  readonly taskId: string;
  readonly rows: readonly TaskRow[];
  readonly onStepToTask: (taskKey: string) => void;
}) {
  const place = useTaskPlace(workspaceId, taskId, rows);
  const steppedBy = useStepButton(taskId);
  return {
    place,
    /** The button that led to this page. */
    steppedBy,
    onStep(step: TaskStep, fromButton: boolean) {
      const target = place?.[step];
      if (!target) return;
      keepStepButton(target.id, fromButton ? step : undefined);
      onStepToTask(target.identifier ?? target.id);
    },
  };
}
