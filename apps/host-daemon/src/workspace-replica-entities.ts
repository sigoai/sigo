import {
  DOCUMENTS_COLLECTION,
  workspaceDocumentListItemSchema,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  TASK_COMMENTS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  TASKS_COLLECTION,
  taskCommentSchema,
  taskRowSchema,
  taskStatusRowSchema,
  type TaskComment,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import {
  PROJECTS_COLLECTION,
  PROJECT_EVENTS_COLLECTION,
  projectEventSchema,
  workspaceProjectSchema,
  type WorkspaceProject,
  type ProjectEvent,
} from "@sigo/workspaces/contract";

type ReplicaCollection =
  | typeof TASKS_COLLECTION
  | typeof TASK_STATUSES_COLLECTION
  | typeof TASK_COMMENTS_COLLECTION
  | typeof DOCUMENTS_COLLECTION
  | typeof PROJECTS_COLLECTION
  | typeof PROJECT_EVENTS_COLLECTION;
export type ReplicaEntity = {
  readonly collection: ReplicaCollection;
  readonly id: string;
  readonly number: number | null;
  readonly data:
    | TaskRow
    | TaskStatusRow
    | TaskComment
    | WorkspaceDocumentListItem
    | WorkspaceProject
    | ProjectEvent;
};

export type ReplicaChange =
  | { readonly collection: ReplicaCollection; readonly id: string; readonly op: "delete" }
  | { readonly op: "upsert"; readonly entity: ReplicaEntity };

export function readReplicaEntity(collection: string, value: unknown): ReplicaEntity | undefined {
  if (collection === DOCUMENTS_COLLECTION) {
    const data = workspaceDocumentListItemSchema.parse(value);
    return { collection, id: data.id, number: null, data };
  }
  if (collection === PROJECTS_COLLECTION) {
    const data = workspaceProjectSchema.parse(value);
    return { collection, id: data.id, number: null, data };
  }
  if (collection === PROJECT_EVENTS_COLLECTION) {
    const data = projectEventSchema.parse(value);
    return { collection, id: data.id, number: null, data };
  }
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

export function isReplicaCollection(collection: string): collection is ReplicaCollection {
  return (
    collection === TASKS_COLLECTION ||
    collection === TASK_STATUSES_COLLECTION ||
    collection === TASK_COMMENTS_COLLECTION ||
    collection === DOCUMENTS_COLLECTION ||
    collection === PROJECTS_COLLECTION ||
    collection === PROJECT_EVENTS_COLLECTION
  );
}

export function upsertReplicaEntity(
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

export function applyReplicaChange(
  tx: SqliteExecutor,
  scope: string,
  workspaceId: string,
  change: ReplicaChange | undefined,
): void {
  if (!change) return;
  if (change.op === "upsert") {
    upsertReplicaEntity(tx, scope, workspaceId, change.entity);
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
