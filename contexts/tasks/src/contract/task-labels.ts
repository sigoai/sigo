import { z } from "zod";

export const TASK_LABELS_COLLECTION = "task_labels";
export const CREATE_TASK_LABEL_MUTATION = "taskLabels.create";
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
const labelIdSchema = z.string().min(1).max(64);
export const taskLabelIdsSchema: z.ZodArray<z.ZodString> = z.array(labelIdSchema);

const taskLabelNameSchema = z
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

export const createTaskLabelInputSchema: z.ZodType<{
  id: string;
  name: string;
  description?: string | undefined;
  taskId?: string | undefined;
}> = z.strictObject({
  id: labelIdSchema,
  name: taskLabelNameSchema,
  description: taskLabelDescriptionSchema.optional(),
  taskId: labelIdSchema.optional(),
});
export type CreateTaskLabelInput = z.infer<typeof createTaskLabelInputSchema>;

export const createTaskLabelResultSchema: z.ZodObject<{ label: typeof taskLabelRowSchema }> =
  z.object({ label: taskLabelRowSchema });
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
