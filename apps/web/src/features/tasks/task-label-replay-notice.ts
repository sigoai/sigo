import {
  CREATE_TASK_MUTATION,
  UPDATE_TASK_MUTATION,
  UPDATE_MANY_TASKS_MUTATION,
  skippedTaskLabelsSchema,
} from "@sigo/tasks/contract";
import { z } from "zod";

import type { TaskToastNotice } from "./workspace-tasks-sync-helpers.ts";

const labelWriteAcknowledgementSchema = z.object({
  skippedLabels: skippedTaskLabelsSchema.optional(),
});

export function taskLabelReplayNotice(
  type: string,
  result: unknown,
): Omit<TaskToastNotice, "id"> | undefined {
  if (
    type === CREATE_TASK_MUTATION ||
    type === UPDATE_TASK_MUTATION ||
    type === UPDATE_MANY_TASKS_MUTATION
  ) {
    const ack = labelWriteAcknowledgementSchema.safeParse(result);
    const warnings = ack.success ? ack.data.skippedLabels : undefined;
    const first = warnings?.[0];
    if (first) {
      const additional = warnings
        ?.slice(1)
        .map(({ labelName, taskIdentifier }) => `${labelName} was not added to ${taskIdentifier}.`)
        .join(" ");
      return {
        kind: "info",
        message: `${first.labelName} was not added to ${first.taskIdentifier}`,
        detail: [
          `${first.deletedByName ?? "A Workspace member"} deleted it. Your other changes were saved.`,
          additional,
        ]
          .filter(Boolean)
          .join(" "),
        undoable: false,
      };
    }
  }

  return undefined;
}
