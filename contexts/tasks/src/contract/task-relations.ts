import { z } from "zod";

import { TASK_RELATION_KINDS } from "../domain/task-relations.ts";
import { taskIdSchema, taskRowSchema } from "./task-row.ts";

// Relations between the Tasks of one Workspace (ADR-0132, Design Decision 0072).

export const TASK_RELATIONS_COLLECTION = "task_relations";
export const CHANGE_TASK_RELATIONS_MUTATION = "tasks.changeRelations";
/** Most relations that one write may set or take away. */
export const TASK_RELATION_CHANGE_LIMIT = 200;

export const taskRelationSchema: z.ZodObject<{
  kind: z.ZodEnum<{
    blocked_by: "blocked_by";
    related_to: "related_to";
    duplicate_of: "duplicate_of";
  }>;
  taskId: z.ZodString;
  relatedTaskId: z.ZodString;
}> = z.object({
  kind: z.enum(TASK_RELATION_KINDS),
  taskId: taskIdSchema,
  relatedTaskId: taskIdSchema,
});

/** `id` is derived from the other three (`taskRelationId`). */
export const taskRelationRowSchema: z.ZodObject<
  typeof taskRelationSchema.shape & {
    id: z.ZodString;
    createdBy: z.ZodString;
    createdAt: z.ZodNumber;
  }
> = taskRelationSchema.extend({
  id: z.string().min(1),
  createdBy: z.string(),
  createdAt: z.number().int(),
});
export type TaskRelationRow = z.infer<typeof taskRelationRowSchema>;

export const taskRelationListSchema: z.ZodArray<typeof taskRelationSchema> = z
  .array(taskRelationSchema.strict())
  .max(TASK_RELATION_CHANGE_LIMIT);

const changeSchema: z.ZodObject<{
  add: z.ZodOptional<typeof taskRelationListSchema>;
  remove: z.ZodOptional<typeof taskRelationListSchema>;
}> = z.strictObject({
  add: taskRelationListSchema.optional(),
  remove: taskRelationListSchema.optional(),
});
const undoSchema: z.ZodObject<{ undoOperationId: z.ZodString }> = z.strictObject({
  undoOperationId: z.string().min(1),
});

/** Setting a relation that is there, or taking away one that is not, changes nothing. */
export const changeTaskRelationsInputSchema: z.ZodUnion<[typeof undoSchema, typeof changeSchema]> =
  z.union([undoSchema, changeSchema]);
export type ChangeTaskRelationsInput = z.infer<typeof changeTaskRelationsInputSchema>;

/** `tasks` are the ones whose status changed with a `Duplicate of`. */
export const changeTaskRelationsResultSchema: z.ZodObject<{
  operationId: z.ZodString;
  added: z.ZodArray<typeof taskRelationRowSchema>;
  removed: z.ZodArray<typeof taskRelationRowSchema>;
  tasks: z.ZodArray<typeof taskRowSchema>;
}> = z.object({
  operationId: z.string().min(1),
  added: z.array(taskRelationRowSchema),
  removed: z.array(taskRelationRowSchema),
  tasks: z.array(taskRowSchema),
});
export type ChangeTaskRelationsResult = z.infer<typeof changeTaskRelationsResultSchema>;
