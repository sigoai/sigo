import { workspaceDocumentListItemSchema, workspaceDocumentSchema } from "@sigo/documents/contract";
import {
  replicaTaskListRowSchema,
  workspaceReplicaAge,
} from "@sigo/host-daemon/workspace-replica-contract";
import {
  taskCommentSchema,
  taskRowSchema,
  taskStatusRowSchema,
  taskViewProjectContextFields,
} from "@sigo/tasks/contract";
import {
  canonicalWorkspaceProjectSchema,
  projectProgressSchema,
  workspaceSchema,
} from "@sigo/workspaces/contract";
import { z } from "zod";

import { envelope } from "./contract-shared.ts";

export const workspaceListOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("workspace_list"),
  workspaces: z.array(workspaceSchema),
  defaultId: z.string().nullable(),
  cache: workspaceReplicaAge.nullable(),
});

export const workspaceViewOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("workspace_view"),
  workspace: workspaceSchema,
  cache: workspaceReplicaAge.nullable(),
});

export const workspaceUseOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("workspace_use"),
  workspace: workspaceSchema,
  cache: workspaceReplicaAge.nullable(),
});

export const taskListOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("task_list"),
  workspace: workspaceSchema,
  tasks: z.array(replicaTaskListRowSchema),
  statuses: z.array(taskStatusRowSchema),
  cache: workspaceReplicaAge.nullable(),
});

export const taskViewOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("task_view"),
  workspace: workspaceSchema,
  task: taskRowSchema,
  status: taskStatusRowSchema.nullable(),
  comments: z.array(taskCommentSchema).optional(),
  ...taskViewProjectContextFields,
  cache: workspaceReplicaAge.nullable(),
});

export const taskWriteOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("task_write"),
  operation: z.enum(["create", "edit", "close", "comment"]),
  id: z.string(),
  mutationId: z.uuid(),
  queued: z.boolean(),
  task: taskRowSchema.optional(),
  comment: taskCommentSchema.optional(),
});

export const documentListOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("document_list"),
  workspace: workspaceSchema,
  documents: z.array(workspaceDocumentListItemSchema),
  cache: workspaceReplicaAge.nullable(),
});

export const documentViewOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("document_view"),
  workspace: workspaceSchema,
  document: workspaceDocumentSchema,
  cache: workspaceReplicaAge.nullable(),
});

export const documentCreateOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("document_create"),
  id: z.uuid(),
  mutationId: z.uuid(),
  queued: z.boolean(),
  document: workspaceDocumentListItemSchema.optional(),
});

export const documentEditOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("document_edit"),
  id: z.uuid(),
  markdown: z.string(),
});

export const projectListOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("project_list"),
  workspace: workspaceSchema,
  projects: z.array(canonicalWorkspaceProjectSchema),
  cache: workspaceReplicaAge.nullable(),
});

export const projectViewOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("project_view"),
  workspace: workspaceSchema,
  project: canonicalWorkspaceProjectSchema,
  progress: projectProgressSchema.optional(),
  cache: workspaceReplicaAge.nullable(),
});

export const projectWriteOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("project_write"),
  operation: z.enum(["create", "edit", "delete", "restore"]),
  id: z.uuid(),
  mutationId: z.uuid(),
  queued: z.boolean(),
  project: canonicalWorkspaceProjectSchema.optional(),
});
