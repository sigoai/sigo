import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  TASK_COMMENTS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  TASKS_COLLECTION,
  formatTaskIdentifier,
  createTaskResultSchema,
  selectTaskRows,
  taskRowSchema,
  taskCommentSchema,
  taskStatusRowSchema,
  type TaskRow,
  type TaskComment,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { z } from "zod";

import {
  replicaTaskListRowSchema,
  type ReplicaTasksRead,
  type WorkspaceReplicaRead,
} from "./workspace-replica-contract.ts";
import { optimisticTaskComments, optimisticTaskRows } from "./workspace-replica-optimistic.ts";
import { mutationOverlay } from "./workspace-replica-outbox.ts";

export const taskProjectionMigration = {
  version: 2,
  name: "replicate_tasks",
  sql: `
    CREATE TABLE replica_sync (
      scope_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      synced_at INTEGER NOT NULL,
      PRIMARY KEY (scope_id, workspace_id),
      FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_workspaces(scope_id, id)
        ON DELETE CASCADE
    );
    CREATE TABLE replica_entities (
      scope_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      number INTEGER,
      data TEXT NOT NULL,
      PRIMARY KEY (scope_id, workspace_id, collection, id),
      FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_sync(scope_id, workspace_id)
        ON DELETE CASCADE
    );
    CREATE INDEX replica_entity_number
      ON replica_entities(scope_id, workspace_id, collection, number);
  `,
};

type TaskCollection =
  | typeof TASKS_COLLECTION
  | typeof TASK_STATUSES_COLLECTION
  | typeof TASK_COMMENTS_COLLECTION;
export type ReplicaEntity = {
  readonly collection: TaskCollection;
  readonly id: string;
  readonly number: number | null;
  readonly data: TaskRow | TaskStatusRow | TaskComment;
};

export type ReplicaChange =
  | { readonly collection: TaskCollection; readonly id: string; readonly op: "delete" }
  | { readonly op: "upsert"; readonly entity: ReplicaEntity };

export function readReplicaEntity(collection: string, value: unknown): ReplicaEntity | undefined {
  if (collection === TASKS_COLLECTION) {
    const data = taskRowSchema.parse(value);
    return { collection, id: data.id, number: data.number, data };
  }
  if (collection === TASK_STATUSES_COLLECTION) {
    const data = taskStatusRowSchema.parse(value);
    return { collection, id: data.id, number: null, data };
  }
  if (collection === TASK_COMMENTS_COLLECTION) {
    const data = taskCommentSchema.parse(value);
    return { collection, id: data.id, number: null, data };
  }
}

export function isTaskCollection(collection: string): collection is TaskCollection {
  return (
    collection === TASKS_COLLECTION ||
    collection === TASK_STATUSES_COLLECTION ||
    collection === TASK_COMMENTS_COLLECTION
  );
}

const syncRow = z.object({ seq: z.number().int(), synced_at: z.number().int() });
const dataRow = z.object({
  data: z.string().transform((value): unknown => JSON.parse(value)),
});

export function readTaskCheckpoint(
  tx: SqliteExecutor,
  scope: string,
  workspaceId: string,
): { seq: number; synced_at: number } | undefined {
  const raw = tx.get(
    "SELECT seq, synced_at FROM replica_sync WHERE scope_id = ? AND workspace_id = ?",
    scope,
    workspaceId,
  );
  return raw && syncRow.parse(raw);
}

export function writeTaskCheckpoint(
  tx: SqliteExecutor,
  scope: string,
  workspaceId: string,
  seq: number,
): void {
  tx.run(
    `INSERT INTO replica_sync (scope_id, workspace_id, seq, synced_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (scope_id, workspace_id) DO UPDATE
       SET seq = excluded.seq, synced_at = excluded.synced_at`,
    scope,
    workspaceId,
    seq,
    Date.now(),
  );
}

export function upsertTaskEntity(
  tx: SqliteExecutor,
  scope: string,
  workspaceId: string,
  entity: ReplicaEntity,
): void {
  tx.run(
    `INSERT INTO replica_entities (scope_id, workspace_id, collection, id, number, data)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (scope_id, workspace_id, collection, id) DO UPDATE
       SET number = excluded.number, data = excluded.data`,
    scope,
    workspaceId,
    entity.collection,
    entity.id,
    entity.number,
    JSON.stringify(entity.data),
  );
}

export function applyTaskChange(
  tx: SqliteExecutor,
  scope: string,
  workspaceId: string,
  change: ReplicaChange | undefined,
): void {
  if (!change) return;
  if (change.op === "upsert") {
    upsertTaskEntity(tx, scope, workspaceId, change.entity);
    return;
  }
  tx.run(
    "DELETE FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ? AND id = ?",
    scope,
    workspaceId,
    change.collection,
    change.id,
  );
}

function replicaTask(workspace: Workspace, raw: unknown): TaskRow {
  const task = taskRowSchema.parse(dataRow.parse(raw).data);
  return {
    ...task,
    identifier: task.number === null ? null : formatTaskIdentifier(workspace.key, task.number),
  };
}

export function readProjectedTasks(
  tx: SqliteExecutor,
  scope: string,
  accountId: string,
  workspace: Workspace,
  checkpoint: { readonly seq: number; readonly synced_at: number },
  input: Extract<WorkspaceReplicaRead, { action: "task_list" | "task_view" }>,
): ReplicaTasksRead | undefined {
  const cache = {
    syncedAt: checkpoint.synced_at,
    ageMs: Math.max(0, Date.now() - checkpoint.synced_at),
  };
  const overlay =
    workspace.role === "guest" ? [] : mutationOverlay(tx, scope, workspace.id, checkpoint.seq);
  const statuses = tx
    .all(
      "SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ?",
      scope,
      workspace.id,
      TASK_STATUSES_COLLECTION,
    )
    .map((raw) => taskStatusRowSchema.parse(dataRow.parse(raw).data));
  if (input.action === "task_view") {
    const column = input.taskId === undefined ? "number" : "id";
    const raw = tx.get(
      `SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ? AND ${column} = ?`,
      scope,
      workspace.id,
      TASKS_COLLECTION,
      input.taskId ?? input.number ?? null,
    );
    const base = raw && replicaTask(workspace, raw);
    const targetId =
      base?.id ??
      input.taskId ??
      overlay.find((entry) => {
        const match = createTaskResultSchema.safeParse(entry.result);
        return match.success && match.data.task.number === input.number;
      })?.mutation.payload.id;
    if (!targetId) return;
    const task = optimisticTaskRows(
      base ? [base] : [],
      statuses,
      overlay.filter((entry) => entry.mutation.payload.id === targetId),
      accountId,
    )[0];
    if (!task || task.deletedAt !== null) return;
    const comments = tx
      .all(
        `SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ?
       AND json_extract(data, '$.taskId') = ? ORDER BY json_extract(data, '$.createdAt'), id`,
        scope,
        workspace.id,
        TASK_COMMENTS_COLLECTION,
        task.id,
      )
      .map((row) => taskCommentSchema.parse(dataRow.parse(row).data));
    return {
      type: "task_view",
      workspace,
      task,
      status: statuses.find((item) => item.id === task.statusId) ?? null,
      comments: optimisticTaskComments(comments, overlay, task.id, accountId),
      cache,
    };
  }
  const tasks = tx
    .all(
      "SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ?",
      scope,
      workspace.id,
      TASKS_COLLECTION,
    )
    .map((raw) => replicaTask(workspace, raw));
  return {
    type: "task_list",
    workspace,
    tasks: selectTaskRows(
      optimisticTaskRows(tasks, statuses, overlay, accountId),
      statuses,
      input.filters,
      accountId,
    ).map((task) => replicaTaskListRowSchema.parse(task)),
    statuses,
    cache,
  };
}
