import { z } from "zod";

export const TASK_LABELS_COLLECTION = "task_labels";
export const CREATE_TASK_LABEL_MUTATION = "taskLabels.create";
export const UPDATE_TASK_LABEL_MUTATION = "taskLabels.update";
export const UNDO_TASK_LABELS_MUTATION = "tasks.undoLabels";
export const taskLabelOperationIdSchema: z.ZodString = z.string().min(1).max(64);
export const undoTaskLabelsInputSchema: z.ZodObject<{ operationId: z.ZodString }> = z.strictObject({
  operationId: taskLabelOperationIdSchema,
});

export const taskLabelChangesSchema: z.ZodObject<{
  added: z.ZodArray<z.ZodString>;
  removed: z.ZodArray<z.ZodString>;
}> = z.object({ added: z.array(z.string()), removed: z.array(z.string()) });
export type TaskLabelChanges = z.infer<typeof taskLabelChangesSchema>;
export const skippedTaskLabelsSchema: z.ZodArray<
  z.ZodObject<{
    taskId: z.ZodString;
    taskIdentifier: z.ZodString;
    labelId: z.ZodString;
    labelName: z.ZodString;
    deletedByAccountId: z.ZodString;
    deletedByName: z.ZodNullable<z.ZodString>;
  }>
> = z.array(
  z.object({
    taskId: z.string(),
    taskIdentifier: z.string(),
    labelId: z.string(),
    labelName: z.string(),
    deletedByAccountId: z.string(),
    deletedByName: z.string().nullable(),
  }),
);
export type SkippedTaskLabel = z.infer<typeof skippedTaskLabelsSchema>[number];

export const TASK_LABEL_NAME_LIMIT = 50;
export const TASK_LABEL_DESCRIPTION_LIMIT = 255;
export const WORKSPACE_TASK_LABEL_LIMIT = 500;
export const TASK_LABEL_LIMIT = 20;

export const WORKSPACE_TASK_LABEL_LIMIT_MESSAGE =
  "This Workspace has 500 labels, the most it can have. Merge or delete some first.";
export const TASK_LABEL_LIMIT_MESSAGE = "A Task can have up to 20 labels.";

export const TASK_LABEL_COLORS = [
  "label-gray",
  "label-red",
  "label-orange",
  "label-yellow",
  "label-green",
  "label-teal",
  "label-blue",
  "label-violet",
] as const;
export type TaskLabelColor = (typeof TASK_LABEL_COLORS)[number];

const taskLabelColorSchema = z.enum(TASK_LABEL_COLORS);
export const labelIdSchema: z.ZodString = z.string().min(1).max(64);
export const taskLabelIdsSchema: z.ZodArray<z.ZodString> = z.array(labelIdSchema);

export const taskLabelNameSchema: z.ZodString = z
  .string()
  .trim()
  .min(1, "Enter a label name.")
  .refine(
    (name) => Array.from(name).length <= TASK_LABEL_NAME_LIMIT,
    "A label name can have up to 50 characters.",
  );
const taskLabelDescriptionSchema = z
  .string()
  .refine(
    (description) => Array.from(description).length <= TASK_LABEL_DESCRIPTION_LIMIT,
    "A label description can have up to 255 characters.",
  );

export const taskLabelRowSchema: z.ZodType<{
  id: string;
  name: string;
  nameKey: string;
  description: string;
  color: TaskLabelColor;
  groupId: string | null;
  mergedIntoId: string | null;
  archivedAt: number | null;
  deletedAt: number | null;
  createdBy: string;
  updatedBy: string;
  createdAt: number;
  updatedAt: number;
}> = z.object({
  id: labelIdSchema,
  name: taskLabelNameSchema,
  nameKey: z.string().min(1),
  description: taskLabelDescriptionSchema,
  color: taskLabelColorSchema,
  groupId: labelIdSchema.nullable(),
  mergedIntoId: labelIdSchema.nullable(),
  archivedAt: z.number().int().nullable(),
  deletedAt: z.number().int().nullable(),
  createdBy: z.string(),
  updatedBy: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type TaskLabelRow = z.infer<typeof taskLabelRowSchema>;

export const createBatchTaskLabelSchema: z.ZodType<{
  id: string;
  name: string;
  color?: TaskLabelColor | undefined;
}> = z.strictObject({
  id: labelIdSchema,
  name: taskLabelNameSchema,
  color: taskLabelColorSchema.optional(),
});
export type CreateBatchTaskLabel = z.infer<typeof createBatchTaskLabelSchema>;

export const createTaskLabelInputSchema: z.ZodType<{
  id: string;
  name: string;
  description?: string | undefined;
  color?: TaskLabelColor | undefined;
  groupId?: string | null | undefined;
  taskId?: string | undefined;
  labelOperationId?: string | undefined;
}> = z.strictObject({
  id: labelIdSchema,
  name: taskLabelNameSchema,
  description: taskLabelDescriptionSchema.optional(),
  color: taskLabelColorSchema.optional(),
  groupId: labelIdSchema.nullable().optional(),
  taskId: labelIdSchema.optional(),
  labelOperationId: taskLabelOperationIdSchema.optional(),
});
export type CreateTaskLabelInput = z.infer<typeof createTaskLabelInputSchema>;

export const updateTaskLabelInputSchema: z.ZodType<{
  id: string;
  name?: string | undefined;
  description?: string | undefined;
  color?: TaskLabelColor | undefined;
}> = z.strictObject({
  id: labelIdSchema,
  name: taskLabelNameSchema.optional(),
  description: taskLabelDescriptionSchema.optional(),
  color: taskLabelColorSchema.optional(),
});
export type UpdateTaskLabelInput = z.infer<typeof updateTaskLabelInputSchema>;

export const createTaskLabelResultSchema: z.ZodObject<{
  label: typeof taskLabelRowSchema;
  labelChanges: z.ZodOptional<typeof taskLabelChangesSchema>;
}> = z.object({ label: taskLabelRowSchema, labelChanges: taskLabelChangesSchema.optional() });
export type CreateTaskLabelResult = z.infer<typeof createTaskLabelResultSchema>;

export function isCanonicalTaskLabel(
  label: Pick<TaskLabelRow, "mergedIntoId" | "deletedAt">,
): boolean {
  return label.mergedIntoId === null && label.deletedAt === null;
}

export function leastUsedTaskLabelColor(
  labels: Iterable<Pick<TaskLabelRow, "color" | "mergedIntoId" | "deletedAt">>,
): TaskLabelColor {
  const counts = new Map<TaskLabelColor, number>();
  for (const label of labels) {
    if (isCanonicalTaskLabel(label)) counts.set(label.color, (counts.get(label.color) ?? 0) + 1);
  }
  return TASK_LABEL_COLORS.reduce((least, color) =>
    (counts.get(color) ?? 0) < (counts.get(least) ?? 0) ? color : least,
  );
}
