import { readRelayOrigin } from "@sigo/relay/contract";
import {
  taskPrioritySchema,
  taskRowSchema,
  taskStatusRowSchema,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import {
  accountIdSchema,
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

export type WorkspaceReplicaRead =
  | { action: "catalog" }
  | { action: "select"; id: string }
  | { action: "task_list"; id: string; filters: ReplicaTaskFilters }
  | { action: "task_view"; id: string; number: number };

export type WorkspaceReplicaRequest =
  | (ReplicaServiceCredential & WorkspaceReplicaRead)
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
    z.strictObject({
      ...accountCredential.shape,
      action: z.literal("task_view"),
      id: workspaceIdSchema,
      number: z.number().int().positive(),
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
      cache: workspaceReplicaAge,
    }),
    z.strictObject({ type: z.literal("ok") }),
    z.strictObject({
      type: z.literal("error"),
      code: z.enum(["usage", "failed", "sign_in_required", "account_mismatch", "sync_pending"]),
      message: z.string(),
    }),
  ],
);
