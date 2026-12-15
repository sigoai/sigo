import {
  CREATE_DOCUMENT_MUTATION,
  createDocumentInputSchema,
  workspaceDocumentListItemSchema,
  workspaceDocumentSchema,
  type CreateDocumentInput,
  type WorkspaceDocument,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import { readRelayOrigin } from "@sigo/relay/contract";
import {
  COMMENT_TASK_MUTATION,
  CREATE_TASK_MUTATION,
  MOVE_TASK_MUTATION,
  UPDATE_TASK_MUTATION,
  commentTaskInputSchema,
  createTaskInputSchema,
  moveTaskInputSchema,
  taskCommentSchema,
  taskPrioritySchema,
  taskRowSchema,
  taskStatusRowSchema,
  taskViewProjectContextFields,
  type TaskContext,
  updateTaskInputSchema,
  type CommentTaskInput,
  type CreateTaskInput,
  type MoveTaskInput,
  type TaskComment,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
  type UpdateTaskInput,
} from "@sigo/tasks/contract";
import {
  accountIdSchema,
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  RESTORE_PROJECT_MUTATION,
  UPDATE_PROJECT_MUTATION,
  createProjectInputSchema,
  projectLifecycleInputSchema,
  updateProjectInputSchema,
  workspaceProjectSchema,
  projectProgressSchema,
  type ProjectProgress,
  type CreateProjectInput,
  type UpdateProjectInput,
  type WorkspaceProject,
  workspaceIdSchema,
  workspaceSchema,
  type Workspace,
} from "@sigo/workspaces/contract";
import { z } from "zod";

export const workspaceReplicaPath = "/workspace-replica/v1";
const serviceOrigin = z
  .string()
  .max(2048)
  .refine((value) => readRelayOrigin(value)?.origin === value);
const accountCredential = z.object({
  service: serviceOrigin,
  token: z.string().min(1).max(4096).optional(),
});

interface ReplicaServiceCredential {
  service: string;
  token?: string | undefined;
}

export interface ReplicaTaskFilters {
  status?: string | undefined;
  priority?: TaskPriority | undefined;
  owner?: string | undefined;
  search?: string | undefined;
}

export type ReplicaProjectOperation =
  | { action: "project_list"; id: string }
  | { action: "project_view"; id: string; reference: string };

export type WorkspaceReplicaRead =
  | { action: "catalog" }
  | { action: "select"; id: string }
  | { action: "task_list"; id: string; filters: ReplicaTaskFilters }
  | { action: "task_view"; id: string; number?: number | undefined; taskId?: string | undefined }
  | { action: "document_list"; id: string }
  | { action: "document_view"; id: string; documentId: string }
  | ReplicaProjectOperation;

export type ReplicaMutation = { mutationId: string } & (
  | { type: typeof CREATE_TASK_MUTATION; payload: CreateTaskInput }
  | { type: typeof MOVE_TASK_MUTATION; payload: MoveTaskInput }
  | { type: typeof UPDATE_TASK_MUTATION; payload: UpdateTaskInput }
  | { type: typeof COMMENT_TASK_MUTATION; payload: CommentTaskInput }
  | { type: typeof CREATE_DOCUMENT_MUTATION; payload: CreateDocumentInput }
  | { type: typeof CREATE_PROJECT_MUTATION; payload: CreateProjectInput }
  | { type: typeof UPDATE_PROJECT_MUTATION; payload: UpdateProjectInput }
  | {
      type: typeof DELETE_PROJECT_MUTATION | typeof RESTORE_PROJECT_MUTATION;
      payload: { id: string };
    }
);

export const replicaMutationSchema: z.ZodType<ReplicaMutation> = z.discriminatedUnion("type", [
  z.strictObject({
    mutationId: z.uuid(),
    type: z.literal(CREATE_TASK_MUTATION),
    payload: createTaskInputSchema,
  }),
  z.strictObject({
    mutationId: z.uuid(),
    type: z.literal(MOVE_TASK_MUTATION),
    payload: moveTaskInputSchema,
  }),
  z.strictObject({
    mutationId: z.uuid(),
    type: z.literal(UPDATE_TASK_MUTATION),
    payload: updateTaskInputSchema,
  }),
  z.strictObject({
    mutationId: z.uuid(),
    type: z.literal(COMMENT_TASK_MUTATION),
    payload: commentTaskInputSchema,
  }),
  z.strictObject({
    mutationId: z.uuid(),
    type: z.literal(CREATE_DOCUMENT_MUTATION),
    payload: createDocumentInputSchema,
  }),
  z.strictObject({
    mutationId: z.uuid(),
    type: z.literal(CREATE_PROJECT_MUTATION),
    payload: createProjectInputSchema,
  }),
  z.strictObject({
    mutationId: z.uuid(),
    type: z.literal(UPDATE_PROJECT_MUTATION),
    payload: updateProjectInputSchema,
  }),
  z.strictObject({
    mutationId: z.uuid(),
    type: z.literal(DELETE_PROJECT_MUTATION),
    payload: projectLifecycleInputSchema,
  }),
  z.strictObject({
    mutationId: z.uuid(),
    type: z.literal(RESTORE_PROJECT_MUTATION),
    payload: projectLifecycleInputSchema,
  }),
]);

export type WorkspaceReplicaMutation = {
  action: "mutate";
  id: string;
  mutation: ReplicaMutation;
  wait: boolean;
};

export type WorkspaceOperation = WorkspaceReplicaRead | WorkspaceReplicaMutation;

export type WorkspaceReplicaRequest =
  | (ReplicaServiceCredential & WorkspaceOperation)
  | { action: "forget"; service: string; accountId: string; receiptId: string };

export const workspaceReplicaRequest: z.ZodType<WorkspaceReplicaRequest> = z.discriminatedUnion(
  "action",
  [
    z.strictObject({ ...accountCredential.shape, action: z.literal("catalog") }),
    z.strictObject({
      ...accountCredential.shape,
      action: z.literal("select"),
      id: workspaceIdSchema,
    }),
    z.strictObject({
      ...accountCredential.shape,
      action: z.literal("task_list"),
      id: workspaceIdSchema,
      filters: z.strictObject({
        status: z.string().trim().min(1).max(128).optional(),
        priority: taskPrioritySchema.optional(),
        owner: z.string().trim().min(1).max(128).optional(),
        search: z.string().trim().min(1).max(500).optional(),
      }),
    }),
    z
      .strictObject({
        ...accountCredential.shape,
        action: z.literal("task_view"),
        id: workspaceIdSchema,
        number: z.number().int().positive().optional(),
        taskId: z.string().min(1).max(64).optional(),
      })
      .refine((input) => (input.number === undefined) !== (input.taskId === undefined)),
    z.strictObject({
      ...accountCredential.shape,
      action: z.literal("document_list"),
      id: workspaceIdSchema,
    }),
    z.strictObject({
      ...accountCredential.shape,
      action: z.literal("document_view"),
      id: workspaceIdSchema,
      documentId: z.uuid(),
    }),
    z.strictObject({
      ...accountCredential.shape,
      action: z.literal("project_list"),
      id: workspaceIdSchema,
    }),
    z.strictObject({
      ...accountCredential.shape,
      action: z.literal("project_view"),
      id: workspaceIdSchema,
      reference: z.string().trim().min(1).max(256),
    }),
    z.strictObject({
      ...accountCredential.shape,
      action: z.literal("mutate"),
      id: workspaceIdSchema,
      mutation: replicaMutationSchema,
      wait: z.boolean(),
    }),
    z.strictObject({
      action: z.literal("forget"),
      service: serviceOrigin,
      accountId: accountIdSchema,
      receiptId: z.string().min(1).max(64),
    }),
  ],
);

export const workspaceReplicaAge: z.ZodObject<{ syncedAt: z.ZodNumber; ageMs: z.ZodNumber }> =
  z.strictObject({
    syncedAt: z.number().int().nonnegative(),
    ageMs: z.number().int().nonnegative(),
  });

const workspaceReplicaCatalog = z.strictObject({
  type: z.literal("catalog"),
  workspaces: z.array(workspaceSchema),
  defaultId: workspaceIdSchema.nullable(),
  cache: workspaceReplicaAge,
});

export const replicaTaskListRowSchema: z.ZodObject<
  Omit<typeof taskRowSchema.shape, "descriptionMarkdown">
> = taskRowSchema.omit({ descriptionMarkdown: true });
type ReplicaTaskListRow = Omit<TaskRow, "descriptionMarkdown">;
type ReplicaAge = z.infer<typeof workspaceReplicaAge>;

export type ReplicaMutationReply =
  | { type: "mutation"; mutationId: string; queued: true }
  | { type: "mutation"; mutationId: string; queued: false; result: unknown };

export type ReplicaTasksRead =
  | {
      type: "task_list";
      workspace: Workspace;
      tasks: ReplicaTaskListRow[];
      statuses: TaskStatusRow[];
      cache: ReplicaAge;
    }
  | {
      type: "task_view";
      workspace: Workspace;
      task: TaskRow;
      status: TaskStatusRow | null;
      comments?: TaskComment[] | undefined;
      project?: TaskContext["project"] | undefined;
      contentTrust?: TaskContext["contentTrust"] | undefined;
      cache: ReplicaAge;
    };

export type ReplicaDocumentsRead =
  | {
      type: "document_list";
      workspace: Workspace;
      documents: WorkspaceDocumentListItem[];
      cache: ReplicaAge;
    }
  | { type: "document_view"; workspace: Workspace; document: WorkspaceDocument; cache: ReplicaAge };

export type ReplicaProjectsRead =
  | { type: "project_list"; workspace: Workspace; projects: WorkspaceProject[]; cache: ReplicaAge }
  | {
      type: "project_view";
      workspace: Workspace;
      project: WorkspaceProject;
      progress?: ProjectProgress | undefined;
      cache: ReplicaAge;
    };

export type WorkspaceReplicaReply =
  | {
      type: "catalog";
      workspaces: Workspace[];
      defaultId: string | null;
      cache: z.infer<typeof workspaceReplicaAge>;
    }
  | ReplicaTasksRead
  | ReplicaDocumentsRead
  | ReplicaProjectsRead
  | ReplicaMutationReply
  | { type: "ok" }
  | {
      type: "error";
      code: "usage" | "failed" | "sign_in_required" | "account_mismatch" | "sync_pending";
      message: string;
    };

export const workspaceReplicaReply: z.ZodType<WorkspaceReplicaReply> = z.discriminatedUnion(
  "type",
  [
    workspaceReplicaCatalog,
    z.strictObject({
      type: z.literal("task_list"),
      workspace: workspaceSchema,
      tasks: z.array(replicaTaskListRowSchema),
      statuses: z.array(taskStatusRowSchema),
      cache: workspaceReplicaAge,
    }),
    z.strictObject({
      type: z.literal("task_view"),
      workspace: workspaceSchema,
      task: taskRowSchema,
      status: taskStatusRowSchema.nullable(),
      comments: z.array(taskCommentSchema).optional(),
      ...taskViewProjectContextFields,
      cache: workspaceReplicaAge,
    }),
    z.strictObject({
      type: z.literal("document_list"),
      workspace: workspaceSchema,
      documents: z.array(workspaceDocumentListItemSchema),
      cache: workspaceReplicaAge,
    }),
    z.strictObject({
      type: z.literal("document_view"),
      workspace: workspaceSchema,
      document: workspaceDocumentSchema,
      cache: workspaceReplicaAge,
    }),
    z.strictObject({
      type: z.literal("project_list"),
      workspace: workspaceSchema,
      projects: z.array(workspaceProjectSchema),
      cache: workspaceReplicaAge,
    }),
    z.strictObject({
      type: z.literal("project_view"),
      workspace: workspaceSchema,
      project: workspaceProjectSchema,
      progress: projectProgressSchema.optional(),
      cache: workspaceReplicaAge,
    }),
    z.discriminatedUnion("queued", [
      z.strictObject({
        type: z.literal("mutation"),
        mutationId: z.uuid(),
        queued: z.literal(true),
      }),
      z.strictObject({
        type: z.literal("mutation"),
        mutationId: z.uuid(),
        queued: z.literal(false),
        result: z.unknown(),
      }),
    ]),
    z.strictObject({ type: z.literal("ok") }),
    z.strictObject({
      type: z.literal("error"),
      code: z.enum(["usage", "failed", "sign_in_required", "account_mismatch", "sync_pending"]),
      message: z.string(),
    }),
  ],
);
