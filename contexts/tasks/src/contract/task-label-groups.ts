import { z } from "zod";

import {
  TASK_LABEL_NAME_LIMIT,
  updateTaskLabelInputSchema,
  type UpdateTaskLabelInput,
} from "./task-labels.ts";

export const TASK_LABEL_GROUPS_COLLECTION = "task_label_groups";
export const EDIT_TASK_LABEL_GROUPS_MUTATION = "taskLabelGroups.edit";
export const TASK_LABEL_GROUP_LIMIT = 50;
export const TASK_LABEL_GROUP_LIMIT_MESSAGE = "This Workspace can have up to 50 label groups.";

const id = z.string().min(1).max(64);
const name = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => Array.from(value).length <= TASK_LABEL_NAME_LIMIT,
    "A group name can have up to 50 characters.",
  );
const selection = z.enum(["one", "many"]);
export const taskLabelGroupRowSchema: z.ZodType<{
  id: string;
  name: string;
  nameKey: string;
  selection: "one" | "many";
}> = z.object({
  id,
  name,
  nameKey: z.string().min(1),
  selection,
});
export type TaskLabelGroupRow = z.infer<typeof taskLabelGroupRowSchema>;

export const editTaskLabelGroupsInputSchema: z.ZodType<
  | { kind: "create"; id: string; name: string; selection: "one" | "many" }
  | { kind: "rename"; id: string; name: string }
  | { kind: "selection"; id: string; selection: "one" | "many" }
  | {
      kind: "move";
      labelId: string;
      groupId: string | null;
      labelEdit?: UpdateTaskLabelInput | undefined;
    }
  | { kind: "delete"; id: string }
  | { kind: "starter"; groupId: string; labelIds: [string, string, string] }
  | { kind: "undo"; operationId: string }
> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("create"), id, name, selection }),
  z.strictObject({ kind: z.literal("rename"), id, name }),
  z.strictObject({ kind: z.literal("selection"), id, selection }),
  z.strictObject({
    kind: z.literal("move"),
    labelId: id,
    groupId: id.nullable(),
    labelEdit: updateTaskLabelInputSchema.optional(),
  }),
  z.strictObject({ kind: z.literal("delete"), id }),
  z.strictObject({ kind: z.literal("starter"), groupId: id, labelIds: z.tuple([id, id, id]) }),
  z.strictObject({ kind: z.literal("undo"), operationId: id }),
]);
export type EditTaskLabelGroupsInput = z.infer<typeof editTaskLabelGroupsInputSchema>;
export const editTaskLabelGroupsResultSchema: z.ZodType<{
  groupName?: string | undefined;
  labelName?: string | undefined;
  affectedTasks?: number | undefined;
  detachedLabels?: number | undefined;
  operationId?: string | undefined;
}> = z.object({
  groupName: z.string().optional(),
  labelName: z.string().optional(),
  affectedTasks: z.number().int().nonnegative().optional(),
  detachedLabels: z.number().int().nonnegative().optional(),
  operationId: id.optional(),
});
export type EditTaskLabelGroupsResult = z.infer<typeof editTaskLabelGroupsResultSchema>;

export const STARTER_TASK_LABEL_GROUP_NAME = "Type";
export const STARTER_TASK_LABELS = [
  { name: "Bug", color: "label-red", description: "Something that should work does not." },
  { name: "Feature", color: "label-violet", description: "Something people could not do before." },
  {
    name: "Improvement",
    color: "label-blue",
    description: "Makes something that already works better.",
  },
] as const;
