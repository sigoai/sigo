import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  TASK_STATUSES_COLLECTION,
  TASKS_COLLECTION,
  formatTaskIdentifier,
  queryTasks,
  taskRowSchema,
  taskStatusRowSchema,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { z } from "zod";

import {
  replicaTaskListRowSchema,
  type ReplicaTaskFilters,
  type ReplicaTasksRead,
  type WorkspaceReplicaRead,
} from "./workspace-replica-contract.ts";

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

type TaskCollection = typeof TASKS_COLLECTION | typeof TASK_STATUSES_COLLECTION;
export type ReplicaEntity = {
  readonly collection: TaskCollection;
  readonly id: string;
  readonly number: number | null;
  readonly data: TaskRow | TaskStatusRow;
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
}

export function isTaskCollection(collection: string): collection is TaskCollection {
  return collection === TASKS_COLLECTION || collection === TASK_STATUSES_COLLECTION;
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

function selectTasks(
  tasks: TaskRow[],
  statuses: TaskStatusRow[],
  filters: ReplicaTaskFilters,
  accountId: string,
) {
  const status = filters.status?.toLowerCase();
  const statusIds = status
    ? statuses
        .filter((entry) => entry.id.toLowerCase() === status || entry.name.toLowerCase() === status)
        .map((entry) => entry.id)
    : undefined;
  if (statusIds?.length === 0) return [];
  const owner = filters.owner === "me" ? accountId : filters.owner;
  const result = queryTasks({
    tasks,
    statuses,
    filters: {
      statusIds,
      priorities: filters.priority ? [filters.priority] : undefined,
      ownerIds: owner === undefined ? undefined : [owner === "unassigned" ? null : owner],
    },
    search: filters.search,
  });
  return result.groups.flatMap((group) =>
    group.tasks.map((task) => replicaTaskListRowSchema.parse(task)),
  );
}

export function readProjectedTasks(
  tx: SqliteExecutor,
  scope: string,
  accountId: string,
  workspace: Workspace,
  syncedAt: number,
  input: Extract<WorkspaceReplicaRead, { action: "task_list" | "task_view" }>,
): ReplicaTasksRead | undefined {
  const cache = { syncedAt, ageMs: Math.max(0, Date.now() - syncedAt) };
  const statuses = tx
    .all(
      "SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ?",
      scope,
      workspace.id,
      TASK_STATUSES_COLLECTION,
    )
    .map((raw) => taskStatusRowSchema.parse(dataRow.parse(raw).data));
  if (input.action === "task_view") {
    const raw = tx.get(
      "SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ? AND number = ?",
      scope,
      workspace.id,
      TASKS_COLLECTION,
      input.number,
    );
    if (!raw) return;
    const task = replicaTask(workspace, raw);
    if (task.deletedAt !== null) return;
    return {
      type: "task_view",
      workspace,
      task,
      status: statuses.find((item) => item.id === task.statusId) ?? null,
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
    tasks: selectTasks(tasks, statuses, input.filters, accountId),
    statuses,
    cache,
  };
}
