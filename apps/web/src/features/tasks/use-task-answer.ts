import type { TaskDeliveryRow, TaskRow } from "@sigo/tasks/contract";
import { useState } from "react";

import {
  checklistAnswerOf,
  checklistStandOf,
  type ChecklistAnswer,
  type ChecklistStand,
} from "./task-checklist-answer.ts";

/** What the newest result says about the checklist of a Task, and where the page shows it. */
export function useTaskAnswer(
  { descriptionMarkdown }: Pick<TaskRow, "descriptionMarkdown">,
  newest: TaskDeliveryRow | undefined,
): {
  readonly answer: ChecklistAnswer | undefined;
  readonly stand: ChecklistStand;
  readonly onChecklistStand: (stand: ChecklistStand | undefined) => void;
} {
  const [told, onChecklistStand] = useState<ChecklistStand>();
  return {
    answer: checklistAnswerOf(newest),
    stand: told ?? checklistStandOf(descriptionMarkdown, newest?.findings ?? []),
    onChecklistStand,
  };
}
