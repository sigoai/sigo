import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  CHANGE_TASK_RELATIONS_MUTATION,
  TASKS_COLLECTION,
  TASK_RELATIONS_COLLECTION,
  changeTaskRelationsResultSchema,
  findTaskStatusByRole,
  normalizeTaskRelation,
  taskRelationId,
  type ChangeTaskRelationsResult,
  type TaskRelation,
} from "../contract.ts";
import {
  taskRelationsCollectionDescriptor,
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
} from "./task-collections.ts";

export interface TaskRelationChange {
  readonly mutationId: string;
  readonly confirmed: Promise<ChangeTaskRelationsResult>;
}

/** Shows the change at once. The Service refuses a circle and a relation inside one line of the tree. */
export function changeTaskRelationsOptimistically(
  session: WorkspaceSyncSession,
  input: {
    readonly add?: readonly TaskRelation[];
    readonly remove?: readonly TaskRelation[];
    readonly actorAccountId?: string | undefined;
  },
): TaskRelationChange {
  const now = Date.now();
  const relations = session.getCollection(taskRelationsCollectionDescriptor);
  const tasks = session.getCollection(tasksCollectionDescriptor);
  const duplicateStatus = findTaskStatusByRole(
    session.getCollection(taskStatusesCollectionDescriptor).list(),
    "duplicate",
  );
  const add = (input.add ?? []).map(normalizeTaskRelation);
  const remove = (input.remove ?? []).map(normalizeTaskRelation);
  const optimistic: WorkspaceOptimisticOp[] = remove.map((relation) => ({
    collection: TASK_RELATIONS_COLLECTION,
    op: "delete",
    id: taskRelationId(relation),
  }));
  for (const relation of add) {
    const id = taskRelationId(relation);
    if (relations.get(id)) continue;
    if (relation.kind === "duplicate_of") {
      for (const { id: replaced, kind, taskId } of relations.list()) {
        if (kind === "duplicate_of" && taskId === relation.taskId)
          optimistic.push({ collection: TASK_RELATIONS_COLLECTION, op: "delete", id: replaced });
      }
      if (duplicateStatus && tasks.get(relation.taskId))
        optimistic.push({
          collection: TASKS_COLLECTION,
          op: "patch",
          id: relation.taskId,
          patch: { statusId: duplicateStatus.id, updatedAt: now },
        });
    }
    optimistic.push({
      collection: TASK_RELATIONS_COLLECTION,
      op: "upsert",
      item: { ...relation, id, createdBy: input.actorAccountId ?? "", createdAt: now },
    });
  }
  return send(session, { ...(input.add && { add }), ...(input.remove && { remove }) }, optimistic);
}

/** Only the Service knows which status a Task had before it became a duplicate, so nothing is shown early. */
export function undoTaskRelationChange(
  session: WorkspaceSyncSession,
  undoOperationId: string,
): TaskRelationChange {
  return send(session, { undoOperationId }, []);
}

function send(
  session: WorkspaceSyncSession,
  payload: Record<string, unknown>,
  optimistic: WorkspaceOptimisticOp[],
): TaskRelationChange {
  const mutationId = uuidv7();
  const confirmed = session
    .mutate({ mutationId, type: CHANGE_TASK_RELATIONS_MUTATION, payload, optimistic })
    .then((ack) => changeTaskRelationsResultSchema.parse(ack.result));
  return { mutationId, confirmed };
}
