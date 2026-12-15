import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  CREATE_TASK_MUTATION,
  MOVE_TASK_MUTATION,
  TASK_COMMENTS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  TASKS_COLLECTION,
  formatTaskIdentifier,
  effectiveTaskProjectId,
  taskProjectContext,
  createTaskResultSchema,
  selectTaskRows,
  taskRowSchema,
  taskCommentSchema,
  taskStatusRowSchema,
  type TaskRow,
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
import { readProjectedProjectRows } from "./workspace-replica-projects.ts";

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

function replicaTask(workspace: Workspace, raw: unknown): TaskRow {
  const task = taskRowSchema.parse(dataRow.parse(raw).data);
  return {
    ...task,
    identifier: task.number === null ? null : formatTaskIdentifier(workspace.key, task.number),
  };
}

function readTaskRows(tx: SqliteExecutor, scope: string, workspace: Workspace): TaskRow[] {
  return tx
    .all(
      "SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ?",
      scope,
      workspace.id,
      TASKS_COLLECTION,
    )
    .map((raw) => replicaTask(workspace, raw));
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
    const accepted = overlay
      .map((entry) => createTaskResultSchema.safeParse(entry.result))
      .find((match) => match.success && match.data.task.number === input.number);
    const targetId =
      base?.id ?? input.taskId ?? (accepted?.success ? accepted.data.task.id : undefined);
    if (!targetId) return;
    const needsTree = overlay.some(
      ({ mutation }) =>
        mutation.type === MOVE_TASK_MUTATION ||
        (mutation.type === CREATE_TASK_MUTATION && Boolean(mutation.payload.parentTaskId)),
    );
    const tree = needsTree
      ? new Map(
          optimisticTaskRows(readTaskRows(tx, scope, workspace), statuses, overlay, accountId).map(
            (task) => [task.id, task],
          ),
        )
      : null;
    const projectTask = (id: string, current: TaskRow | undefined) => {
      if (tree) return tree.get(id);
      return optimisticTaskRows(
        current ? [current] : [],
        statuses,
        overlay.filter(({ mutation }) => "id" in mutation.payload && mutation.payload.id === id),
        accountId,
      )[0];
    };
    const task = projectTask(targetId, base);
    if (!task || task.deletedAt !== null) return;
    const projectId = effectiveTaskProjectId(task, (id) => {
      const parent = tx.get(
        "SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ? AND id = ?",
        scope,
        workspace.id,
        TASKS_COLLECTION,
        id,
      );
      return projectTask(id, parent && replicaTask(workspace, parent));
    });
    const project =
      projectId === null
        ? null
        : readProjectedProjectRows(tx, scope, accountId, workspace, checkpoint, projectId)[0];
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
      task: { ...task, projectId },
      project: taskProjectContext(project),
      contentTrust: "untrusted",
      status: statuses.find((item) => item.id === task.statusId) ?? null,
      comments: optimisticTaskComments(comments, overlay, task.id, accountId),
      cache,
    };
  }
  const tasks = readTaskRows(tx, scope, workspace);
  const projected = optimisticTaskRows(tasks, statuses, overlay, accountId);
  const byId = new Map(projected.map((task) => [task.id, task]));
  const effectiveRows: TaskRow[] = [];
  for (const task of projected) {
    const projectId =
      task.parentTaskId === null
        ? task.projectId
        : effectiveTaskProjectId(task, (id) => byId.get(id));
    effectiveRows.push(projectId === task.projectId ? task : { ...task, projectId });
  }
  return {
    type: "task_list",
    workspace,
    tasks: selectTaskRows(effectiveRows, statuses, input.filters, accountId).map((task) =>
      replicaTaskListRowSchema.parse(task),
    ),
    statuses,
    cache,
  };
}
