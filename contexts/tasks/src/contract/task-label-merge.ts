import { z } from "zod";

import { taskLabelRowSchema } from "./task-labels.ts";

export const MERGE_TASK_LABEL_MUTATION = "taskLabels.merge";
export const UNDO_TASK_LABEL_MERGE_MUTATION = "taskLabels.undoMerge";

const labelId: z.ZodString = z.string().min(1).max(64);

export const mergeTaskLabelInputSchema: z.ZodObject<{
  sourceId: typeof labelId;
  targetId: typeof labelId;
}> = z.strictObject({ sourceId: labelId, targetId: labelId });

export const undoTaskLabelMergeInputSchema: z.ZodObject<{
  sourceId: typeof labelId;
  operationId: z.ZodString;
}> = z.strictObject({ sourceId: labelId, operationId: z.string().min(1).max(128) });

export const mergeTaskLabelResultSchema: z.ZodObject<{
  source: typeof taskLabelRowSchema;
  target: typeof taskLabelRowSchema;
  taskCount: z.ZodNumber;
}> = z.object({
  source: taskLabelRowSchema,
  target: taskLabelRowSchema,
  taskCount: z.number().int().nonnegative(),
});

export type MergeTaskLabelInput = z.infer<typeof mergeTaskLabelInputSchema>;
export type UndoTaskLabelMergeInput = z.infer<typeof undoTaskLabelMergeInputSchema>;
export type MergeTaskLabelResult = z.infer<typeof mergeTaskLabelResultSchema>;
