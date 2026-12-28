import { descriptionConversionSourceSchema } from "@sigo/collab/schema";
import { z } from "zod";

import { taskAssigneeSchema } from "../domain/assignee.ts";
import { taskDueDateSchema } from "../domain/due-date.ts";
import { taskActivityEntrySchema } from "../domain/events.ts";
import { taskPrioritySchema } from "../domain/priority.ts";
import { taskWorkSchema } from "../domain/task-work.ts";
import {
  skippedTaskLabelsSchema,
  taskLabelChangesSchema,
  taskLabelIdsSchema,
  taskLabelOperationIdSchema,
} from "./task-labels.ts";

// Core Task domain contract for Workspace Tasks v1 (SIGO-652, ADR-0059, ADR-0060, Decision 0124).

export { TASKS_COLLECTION } from "../domain/identifier.ts";
export const TASK_STATUSES_COLLECTION = "task_statuses";
export const TASK_COMMENTS_COLLECTION = "task_comments";
export const TASK_COMPLETIONS_COLLECTION = "task_completions";

export const CREATE_TASK_MUTATION = "tasks.create";
export const CREATE_MANY_TASKS_MUTATION = "tasks.createMany";
export const MAX_CREATE_TASK_BATCH_SIZE = 50;
export const UPDATE_TASK_MUTATION = "tasks.update";
export const MOVE_TASK_MUTATION = "tasks.move";
export const DELETE_TASK_MUTATION = "tasks.delete";
export const RESTORE_TASK_MUTATION = "tasks.restore";
export const COMMENT_TASK_MUTATION = "tasks.comment";

export const LIST_TASK_EVENTS_QUERY = "tasks.listEvents";
export const LIST_PROJECT_TASK_COMPLETIONS_QUERY = "tasks.listProjectCompletions";
export const GET_TASK_CONTEXT_QUERY = "tasks.getContext";
export const GET_DELETED_TASK_INFO_QUERY = "tasks.getDeletedInfo";
export const RESOLVE_TASK_BY_NUMBER_QUERY = "tasks.resolveByNumber";

/** HTTP endpoint resolving `<KEY>-<number>` (current or former Workspace key) to its canonical Task. */
export const TASKS_RESOLVE_PATH = "/v1/workspaces/tasks/resolve";

export const taskIdSchema: z.ZodString = z.string().min(1).max(64);
export const taskStatusIdSchema: z.ZodString = z.string().min(1).max(64);
export const taskTitleSchema: z.ZodString = z.string().trim().min(1).max(500);
export const taskAccountIdSchema: z.ZodString = z.string().min(1).max(128);
export const taskProjectIdSchema: z.ZodString = z.string().min(1).max(64);

export const taskDescriptionSourceSchema: z.ZodEnum<{ client: "client"; markdown: "markdown" }> =
  z.enum(["client", "markdown"]);
export type TaskDescriptionSource = z.infer<typeof taskDescriptionSourceSchema>;

export const taskRowSchema: z.ZodObject<{
  id: z.ZodString;
  number: z.ZodNullable<z.ZodNumber>;
  identifier: z.ZodNullable<z.ZodString>;
  title: z.ZodString;
  statusId: z.ZodString;
  priority: typeof taskPrioritySchema;
  assignee: typeof taskAssigneeSchema;
  work: z.ZodOptional<typeof taskWorkSchema>;
  dueDate: z.ZodNullable<z.ZodString>;
  descriptionMarkdown: z.ZodString;
  descriptionSource: typeof taskDescriptionSourceSchema;
  projectId: z.ZodNullable<z.ZodString>;
  parentTaskId: z.ZodNullable<z.ZodString>;
  subTaskOrderKey: z.ZodNullable<z.ZodString>;
  manualOrderKey: z.ZodString;
  labelIds: z.ZodDefault<typeof taskLabelIdsSchema>;
  createdBy: z.ZodString;
  createdAt: z.ZodNumber;
  updatedAt: z.ZodNumber;
  deletedAt: z.ZodNullable<z.ZodNumber>;
  deletedBy: z.ZodNullable<z.ZodString>;
}> = z.object({
  id: taskIdSchema,
  number: z.number().int().positive().nullable(),
  identifier: z.string().nullable(),
  title: z.string(),
  statusId: taskStatusIdSchema,
  priority: taskPrioritySchema,
  assignee: taskAssigneeSchema,
  work: taskWorkSchema.optional(),
  dueDate: taskDueDateSchema.nullable(),
  descriptionMarkdown: z.string(),
  descriptionSource: taskDescriptionSourceSchema,
  projectId: taskProjectIdSchema.nullable(),
  parentTaskId: taskIdSchema.nullable(),
  subTaskOrderKey: z.string().min(1).nullable(),
  manualOrderKey: z.string().min(1),
  labelIds: taskLabelIdsSchema.default(() => []),
  createdBy: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  deletedAt: z.number().int().nullable(),
  deletedBy: taskAccountIdSchema.nullable(),
});
export type TaskRow = z.infer<typeof taskRowSchema>;

export const taskParentRecoveryHintSchema: z.ZodObject<{
  projectId: z.ZodNullable<z.ZodString>;
}> = z.object({ projectId: taskProjectIdSchema.nullable() });
export type TaskParentRecoveryHint = z.infer<typeof taskParentRecoveryHintSchema>;

export const taskParentRecoverySchema: z.ZodObject<{
  parentIdentifier: z.ZodString;
  parentPurged: z.ZodBoolean;
  projectId: z.ZodNullable<z.ZodString>;
  projectName: z.ZodNullable<z.ZodString>;
  projectPurged: z.ZodBoolean;
}> = z.object({
  parentIdentifier: z.string(),
  parentPurged: z.boolean(),
  projectId: taskProjectIdSchema.nullable(),
  projectName: z.string().nullable(),
  projectPurged: z.boolean(),
});
export type TaskParentRecovery = z.infer<typeof taskParentRecoverySchema>;

export const createTaskInputSchema: z.ZodObject<{
  id: z.ZodString;
  title: z.ZodString;
  statusId: z.ZodOptional<z.ZodString>;
  priority: z.ZodOptional<typeof taskPrioritySchema>;
  assignee: z.ZodOptional<typeof taskAssigneeSchema>;
  dueDate: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  descriptionSource: z.ZodOptional<typeof taskDescriptionSourceSchema>;
  descriptionMarkdown: z.ZodOptional<z.ZodString>;
  projectId: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  parentTaskId: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  beforeTaskId: z.ZodOptional<z.ZodString>;
  parentRecovery: z.ZodOptional<typeof taskParentRecoveryHintSchema>;
  labelIds: z.ZodOptional<typeof taskLabelIdsSchema>;
  restoreLabelIds: z.ZodOptional<typeof taskLabelIdsSchema>;
}> = z.strictObject({
  id: taskIdSchema,
  title: taskTitleSchema,
  statusId: taskStatusIdSchema.optional(),
  priority: taskPrioritySchema.optional(),
  assignee: taskAssigneeSchema.optional(),
  dueDate: taskDueDateSchema.nullable().optional(),
  descriptionSource: taskDescriptionSourceSchema.optional(),
  descriptionMarkdown: z.string().max(524_288).optional(),
  projectId: taskProjectIdSchema.nullable().optional(),
  parentTaskId: taskIdSchema.nullable().optional(),
  beforeTaskId: taskIdSchema.optional(),
  parentRecovery: taskParentRecoveryHintSchema.optional(),
  labelIds: taskLabelIdsSchema.optional(),
  restoreLabelIds: taskLabelIdsSchema.optional(),
});
export type CreateTaskInput = z.infer<typeof createTaskInputSchema>;

export const taskStatusMoveNoticeSchema: z.ZodObject<{
  taskId: z.ZodString;
  taskIdentifier: z.ZodString;
  sourceStatusId: z.ZodString;
  sourceStatusName: z.ZodString;
  targetStatusId: z.ZodString;
  targetStatusName: z.ZodString;
  deletedByAccountId: z.ZodNullable<z.ZodString>;
  deletedByName: z.ZodNullable<z.ZodString>;
}> = z.object({
  taskId: taskIdSchema,
  taskIdentifier: z.string().min(1),
  sourceStatusId: taskStatusIdSchema,
  sourceStatusName: z.string(),
  targetStatusId: taskStatusIdSchema,
  targetStatusName: z.string(),
  deletedByAccountId: z.string().nullable(),
  deletedByName: z.string().nullable(),
});
export type TaskStatusMoveNotice = z.infer<typeof taskStatusMoveNoticeSchema>;

export const createTaskResultSchema: z.ZodObject<{
  task: typeof taskRowSchema;
  recovery: z.ZodOptional<typeof taskParentRecoverySchema>;
  skippedLabels: z.ZodOptional<typeof skippedTaskLabelsSchema>;
  statusMoves: z.ZodOptional<z.ZodArray<typeof taskStatusMoveNoticeSchema>>;
}> = z.object({
  task: taskRowSchema,
  recovery: taskParentRecoverySchema.optional(),
  skippedLabels: skippedTaskLabelsSchema.optional(),
  statusMoves: z.array(taskStatusMoveNoticeSchema).optional(),
});
export type CreateTaskResult = z.infer<typeof createTaskResultSchema>;

export const createTaskBatchItemSchema: z.ZodObject<
  Omit<typeof createTaskInputSchema.shape, "labelIds" | "restoreLabelIds"> & {
    labelIds: z.ZodOptional<z.ZodNever>;
    restoreLabelIds: z.ZodOptional<z.ZodNever>;
  }
> = createTaskInputSchema.extend({
  labelIds: z.never().optional(),
  restoreLabelIds: z.never().optional(),
});
export type CreateTaskBatchItem = z.infer<typeof createTaskBatchItemSchema>;

const createTaskBatchSchema: z.ZodObject<{
  tasks: z.ZodArray<typeof createTaskBatchItemSchema>;
  conversion: z.ZodOptional<typeof descriptionConversionSourceSchema>;
}> = z.strictObject({
  tasks: z.array(createTaskBatchItemSchema).min(1).max(MAX_CREATE_TASK_BATCH_SIZE),
  conversion: descriptionConversionSourceSchema.optional(),
});
const undoTaskBatchSchema: z.ZodObject<{ undoOperationId: z.ZodString }> = z.strictObject({
  undoOperationId: z.string().min(1),
});
export const createManyTasksInputSchema: z.ZodUnion<
  [typeof createTaskBatchSchema, typeof undoTaskBatchSchema]
> = z.union([createTaskBatchSchema, undoTaskBatchSchema]);

export const createManyTasksResultSchema: z.ZodObject<{
  operationId: z.ZodString;
  tasks: z.ZodArray<typeof createTaskResultSchema>;
  purged: z.ZodOptional<z.ZodLiteral<true>>;
}> = z
  .object({
    operationId: z.string().min(1),
    tasks: z.array(createTaskResultSchema).max(MAX_CREATE_TASK_BATCH_SIZE),
    purged: z.literal(true).optional(),
  })
  .refine(({ tasks, purged }) => (purged ? tasks.length === 0 : tasks.length > 0));
export type CreateManyTasksResult = z.infer<typeof createManyTasksResultSchema>;

export const undoCreatedTasksResultSchema: z.ZodObject<{
  operationId: z.ZodString;
  tasks: z.ZodTuple<[]>;
  deletedTaskIds: z.ZodArray<typeof taskIdSchema>;
}> = z.object({
  operationId: z.string().min(1),
  tasks: z.tuple([]),
  deletedTaskIds: z.array(taskIdSchema).min(1).max(MAX_CREATE_TASK_BATCH_SIZE),
});
export type UndoCreatedTasksResult = z.infer<typeof undoCreatedTasksResultSchema>;

/** Per-field LWW update patch; only provided keys overwrite the stored Task columns. */
export const updateTaskInputSchema: z.ZodObject<{
  id: z.ZodString;
  title: z.ZodOptional<z.ZodString>;
  statusId: z.ZodOptional<z.ZodString>;
  priority: z.ZodOptional<typeof taskPrioritySchema>;
  assignee: z.ZodOptional<typeof taskAssigneeSchema>;
  dueDate: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  projectId: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  parentTaskId: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  descriptionMarkdown: z.ZodOptional<z.ZodString>;
  expectedDescriptionMarkdown: z.ZodOptional<z.ZodString>;
  labelOperationId: z.ZodOptional<typeof taskLabelOperationIdSchema>;
  addLabelIds: z.ZodOptional<typeof taskLabelIdsSchema>;
  removeLabelIds: z.ZodOptional<typeof taskLabelIdsSchema>;
}> = z.strictObject({
  id: taskIdSchema,
  title: taskTitleSchema.optional(),
  statusId: taskStatusIdSchema.optional(),
  priority: taskPrioritySchema.optional(),
  assignee: taskAssigneeSchema.optional(),
  dueDate: taskDueDateSchema.nullable().optional(),
  projectId: taskProjectIdSchema.nullable().optional(),
  parentTaskId: taskIdSchema.nullable().optional(),
  descriptionMarkdown: z.string().max(524_288).optional(),
  expectedDescriptionMarkdown: z.string().max(524_288).optional(),
  labelOperationId: taskLabelOperationIdSchema.optional(),
  addLabelIds: taskLabelIdsSchema.optional(),
  removeLabelIds: taskLabelIdsSchema.optional(),
});
export type UpdateTaskInput = z.infer<typeof updateTaskInputSchema>;

export const updateTaskResultSchema: z.ZodObject<{
  task: typeof taskRowSchema;
  labelChanges: z.ZodOptional<typeof taskLabelChangesSchema>;
  skippedLabels: z.ZodOptional<typeof skippedTaskLabelsSchema>;
  statusMoves: z.ZodOptional<z.ZodArray<typeof taskStatusMoveNoticeSchema>>;
}> = z.object({
  task: taskRowSchema,
  labelChanges: taskLabelChangesSchema.optional(),
  skippedLabels: skippedTaskLabelsSchema.optional(),
  statusMoves: z.array(taskStatusMoveNoticeSchema).optional(),
});
export type UpdateTaskResult = z.infer<typeof updateTaskResultSchema>;

const moveTaskPositionInputSchema: z.ZodObject<{
  ids: z.ZodArray<z.ZodString>;
  parentTaskId: z.ZodNullable<z.ZodString>;
  beforeTaskId: z.ZodOptional<z.ZodString>;
  keepPositionInParent: z.ZodOptional<z.ZodLiteral<true>>;
}> = z.strictObject({
  ids: z.array(taskIdSchema).min(1),
  parentTaskId: taskIdSchema.nullable(),
  beforeTaskId: taskIdSchema.optional(),
  keepPositionInParent: z.literal(true).optional(),
});
const undoTaskMoveInputSchema: z.ZodObject<{ undoOperationId: z.ZodString }> = z.strictObject({
  undoOperationId: z.string().min(1),
});

export const moveTaskInputSchema: z.ZodUnion<
  [typeof moveTaskPositionInputSchema, typeof undoTaskMoveInputSchema]
> = z.union([moveTaskPositionInputSchema, undoTaskMoveInputSchema]);
export type MoveTaskInput = z.infer<typeof moveTaskInputSchema>;
export type MoveTaskPositionInput = z.infer<typeof moveTaskPositionInputSchema>;

export const moveTaskResultSchema: z.ZodObject<{
  operationId: z.ZodString;
  tasks: z.ZodArray<typeof taskRowSchema>;
}> = z.object({
  operationId: z.string(),
  tasks: z.array(taskRowSchema),
});
export type MoveTaskResult = z.infer<typeof moveTaskResultSchema>;

export const commentTaskInputSchema: z.ZodObject<{
  id: z.ZodString;
  taskId: z.ZodString;
  body: z.ZodString;
}> = z.object({
  id: taskIdSchema,
  taskId: taskIdSchema,
  body: z.string().trim().min(1).max(4000),
});
export type CommentTaskInput = z.infer<typeof commentTaskInputSchema>;

export const taskCommentSchema: z.ZodObject<{
  id: z.ZodString;
  taskId: z.ZodString;
  body: z.ZodString;
  authorId: z.ZodString;
  createdAt: z.ZodNumber;
}> = commentTaskInputSchema.extend({
  authorId: taskAccountIdSchema,
  createdAt: z.number().int().nonnegative(),
});
export type TaskComment = z.infer<typeof taskCommentSchema>;

export const commentTaskResultSchema: z.ZodObject<{ comment: typeof taskCommentSchema }> = z.object(
  { comment: taskCommentSchema },
);

// ID-only callers must explicitly opt in before deletion can include any descendants.
export const deleteTaskInputSchema: z.ZodObject<{
  id: z.ZodString;
  subtree: z.ZodOptional<z.ZodLiteral<true>>;
}> = z.strictObject({
  id: taskIdSchema,
  subtree: z.literal(true).optional(),
});
export type DeleteTaskInput = z.infer<typeof deleteTaskInputSchema>;

export const deleteTaskResultSchema: z.ZodObject<{
  deleted: z.ZodLiteral<true>;
  deletedAt: z.ZodNumber;
  restoreDeadline: z.ZodNumber;
  deletedTaskIds: z.ZodOptional<z.ZodArray<z.ZodString>>;
}> = z.object({
  deleted: z.literal(true),
  deletedAt: z.number().int(),
  restoreDeadline: z.number().int(),
  deletedTaskIds: z.array(taskIdSchema).optional(),
});
export type DeleteTaskResult = z.infer<typeof deleteTaskResultSchema>;

export const restoreTaskInputSchema: z.ZodObject<{
  id: z.ZodString;
  expectedDeleteMutationId: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: taskIdSchema,
  expectedDeleteMutationId: z.string().min(1).optional(),
});
export type RestoreTaskInput = z.infer<typeof restoreTaskInputSchema>;

export const restoreTaskResultSchema: z.ZodObject<{
  task: typeof taskRowSchema;
  recovery: z.ZodOptional<typeof taskParentRecoverySchema>;
}> = z.object({
  task: taskRowSchema,
  recovery: taskParentRecoverySchema.optional(),
});
export type RestoreTaskResult = z.infer<typeof restoreTaskResultSchema>;

export const listTaskEventsInputSchema: z.ZodObject<{
  taskId: z.ZodString;
}> = z.object({
  taskId: taskIdSchema,
});
export type ListTaskEventsInput = z.infer<typeof listTaskEventsInputSchema>;

export const listTaskEventsResultSchema: z.ZodObject<{
  events: z.ZodArray<typeof taskActivityEntrySchema>;
}> = z.object({
  events: z.array(taskActivityEntrySchema),
});
export type ListTaskEventsResult = z.infer<typeof listTaskEventsResultSchema>;

export const taskCompletionSchema: z.ZodObject<{
  id: z.ZodString;
  taskId: z.ZodString;
  actorAccountId: z.ZodNullable<z.ZodString>;
  actorName: z.ZodNullable<z.ZodString>;
  createdAt: z.ZodNumber;
}> = z.object({
  id: z.string(),
  taskId: taskIdSchema,
  actorAccountId: z.string().nullable(),
  actorName: z.string().nullable(),
  createdAt: z.number().int(),
});
export type TaskCompletion = z.infer<typeof taskCompletionSchema>;

export const listProjectTaskCompletionsInputSchema: z.ZodObject<{ projectId: z.ZodUUID }> =
  z.object({ projectId: z.uuid() });
const projectTaskCompletionSchema: z.ZodObject<{
  id: z.ZodString;
  taskIdentifier: z.ZodString;
  actorAccountId: z.ZodNullable<z.ZodString>;
  actorName: z.ZodNullable<z.ZodString>;
  createdAt: z.ZodNumber;
}> = z.object({
  id: z.string(),
  taskIdentifier: z.string(),
  actorAccountId: z.string().nullable(),
  actorName: z.string().nullable(),
  createdAt: z.number().int(),
});
export type ProjectTaskCompletion = z.infer<typeof projectTaskCompletionSchema>;
export const listProjectTaskCompletionsResultSchema: z.ZodObject<{
  events: z.ZodArray<typeof projectTaskCompletionSchema>;
}> = z.object({ events: z.array(projectTaskCompletionSchema) });
