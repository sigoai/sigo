import type { TaskDeliveryRow, TaskRow } from "@sigo/tasks/contract";
import { useTaskDeliveries } from "@sigo/tasks/headless";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { useState } from "react";

import {
  checklistAnswerOf,
  checklistStandOf,
  type ChecklistAnswer,
  type ChecklistStand,
} from "./task-checklist-answer.ts";
import { useTaskPageAsks } from "./task-page-asks.ts";

/** What came of a Task, what the newest result says about its checklist, and where the page shows that. */
export function useTaskOutcome(
  session: WorkspaceSyncSession,
  workspaceId: string,
  task: Pick<TaskRow, "id" | "descriptionMarkdown" | "delivery">,
): {
  /** The newest first. */
  readonly deliveries: readonly TaskDeliveryRow[];
  readonly newest: TaskDeliveryRow | undefined;
  /** The decision about the newest one has not reached the Service. */
  readonly isUnsent: boolean;
  readonly answer: ChecklistAnswer | undefined;
  readonly stand: ChecklistStand;
  readonly onChecklistStand: (stand: ChecklistStand | undefined) => void;
} {
  const { deliveries, unsentId } = useTaskDeliveries(session, task.id);
  useTaskPageAsks(workspaceId, task);
  const [told, onChecklistStand] = useState<ChecklistStand>();
  const [newest] = deliveries;
  return {
    deliveries,
    newest,
    isUnsent: newest !== undefined && unsentId === newest.id,
    answer: checklistAnswerOf(newest),
    stand: told ?? checklistStandOf(task.descriptionMarkdown, newest?.findings ?? []),
    onChecklistStand,
  };
}
