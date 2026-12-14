import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import type { WorkspaceMutateOutput } from "@sigo/workspaces/contract";

import {
  CREATE_DOCUMENT_MUTATION,
  DELETE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  MOVE_DOCUMENT_MUTATION,
  RESTORE_DOCUMENT_MUTATION,
  SET_DOCUMENT_ICON_MUTATION,
  SET_DOCUMENT_PROJECT_MUTATION,
  createDocumentInputSchema,
  createWorkspaceDocumentListItem,
  deleteDocumentInputSchema,
  deleteDocumentResultSchema,
  moveDocumentInputSchema,
  restoreDocumentInputSchema,
  restoreDocumentResultSchema,
  setDocumentIconInputSchema,
  setDocumentProjectInputSchema,
  type CreateDocumentInput,
  type DeleteDocumentResult,
  type MoveDocumentInput,
  type RestoreDocumentResult,
  type SetDocumentIconInput,
  type SetDocumentProjectInput,
  type WorkspaceDocumentListItem,
} from "../document-contract.ts";
import { generateTrailingSortKey } from "../document-ids.ts";
import { documentsCollectionDescriptor } from "./document-collections.ts";

export interface DeleteDocumentOptimisticallyHandle {
  readonly mutationId: string;
  readonly document: WorkspaceDocumentListItem;
  readonly deletedIds: readonly string[];
  readonly nestedCount: number;
  readonly confirmed: Promise<DeleteDocumentResult>;
}

export interface RestoreDocumentOptimisticallyHandle {
  readonly mutationId: string;
  readonly document: WorkspaceDocumentListItem;
  readonly restoredIds: readonly string[];
  readonly nestedCount: number;
  readonly movedToTopLevel: boolean;
  readonly formerParentTitle: string | null;
  readonly confirmed: Promise<RestoreDocumentResult>;
}

function nextSiblingSortKey(session: WorkspaceSyncSession, parentId: string | null): string {
  const siblings = session
    .getCollection(documentsCollectionDescriptor)
    .list()
    .filter((doc) => doc.deletedAt === null && doc.parentId === parentId);
  let maxKey: string | null = null;
  for (const sibling of siblings) {
    if (maxKey === null || sibling.sortKey > maxKey) {
      maxKey = sibling.sortKey;
    }
  }
  return generateTrailingSortKey(maxKey);
}

function collectLiveSubtreeIds(
  docs: readonly WorkspaceDocumentListItem[],
  rootId: string,
): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const doc of docs) {
    if (doc.deletedAt !== null || doc.parentId === null) continue;
    const list = childrenByParent.get(doc.parentId);
    if (list) list.push(doc.id);
    else childrenByParent.set(doc.parentId, [doc.id]);
  }
  const visited = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = childrenByParent.get(current);
    if (!children) continue;
    for (const childId of children) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      queue.push(childId);
    }
  }
  return [...visited];
}

export function createDocumentOptimistically(
  session: WorkspaceSyncSession,
  input: CreateDocumentInput,
  actorAccountId: string | null = null,
): Promise<WorkspaceMutateOutput> {
  const parsed = createDocumentInputSchema.parse(input);
  const sortKey = parsed.sortKey ?? nextSiblingSortKey(session, parsed.parentId ?? null);
  const payload: CreateDocumentInput = { ...parsed, sortKey };
  return session.mutate({
    mutationId: crypto.randomUUID(),
    type: CREATE_DOCUMENT_MUTATION,
    payload,
    optimistic: [
      {
        collection: DOCUMENTS_COLLECTION,
        op: "upsert",
        item: createWorkspaceDocumentListItem(payload, Date.now(), actorAccountId),
      },
    ],
  });
}

export function moveDocumentOptimistically(
  session: WorkspaceSyncSession,
  input: MoveDocumentInput,
): Promise<WorkspaceMutateOutput> {
  const payload = moveDocumentInputSchema.parse(input);
  // Patch `parentId` and `sortKey` atomically as one `position` field group so concurrent
  // local title projections (`local-title:<docId>`) are never overwritten (ADR-0069).
  // Nesting a root clears its stored `projectId` to obey `CHECK (project_id IS NULL OR parent_id IS NULL)`.
  const patch: Record<string, unknown> =
    payload.parentId !== null
      ? { parentId: payload.parentId, sortKey: payload.sortKey, projectId: null }
      : { parentId: null, sortKey: payload.sortKey };
  return session.mutate({
    mutationId: crypto.randomUUID(),
    type: MOVE_DOCUMENT_MUTATION,
    payload,
    optimistic: [
      {
        collection: DOCUMENTS_COLLECTION,
        op: "patch",
        id: payload.id,
        patch,
        when: [{ field: "deletedAt", op: "eq", value: null }],
      },
    ],
  });
}

export function setDocumentIconOptimistically(
  session: WorkspaceSyncSession,
  input: SetDocumentIconInput,
): Promise<WorkspaceMutateOutput> {
  const payload = setDocumentIconInputSchema.parse(input);
  return session.mutate({
    mutationId: crypto.randomUUID(),
    type: SET_DOCUMENT_ICON_MUTATION,
    payload,
    optimistic: [
      {
        collection: DOCUMENTS_COLLECTION,
        op: "patch",
        id: payload.id,
        patch: { icon: payload.icon },
        when: [{ field: "deletedAt", op: "eq", value: null }],
      },
    ],
  });
}

export function setDocumentProjectOptimistically(
  session: WorkspaceSyncSession,
  input: SetDocumentProjectInput,
): Promise<WorkspaceMutateOutput> | undefined {
  const payload = setDocumentProjectInputSchema.parse(input);
  const current = session.getCollection(documentsCollectionDescriptor).get(payload.id);
  if (!current || current.parentId !== null) return;
  return session.mutate({
    mutationId: crypto.randomUUID(),
    type: SET_DOCUMENT_PROJECT_MUTATION,
    payload,
    optimistic: [
      {
        collection: DOCUMENTS_COLLECTION,
        op: "patch",
        id: payload.id,
        patch: { projectId: payload.projectId },
        when: [{ field: "parentId", op: "eq", value: null }],
      },
    ],
  });
}

export function deleteDocumentOptimistically(
  session: WorkspaceSyncSession,
  id: string,
  actor: { readonly accountId: string | null; readonly name: string | null },
): DeleteDocumentOptimisticallyHandle | undefined {
  const payload = deleteDocumentInputSchema.parse({ id });
  const collection = session.getCollection(documentsCollectionDescriptor);
  const target = collection.get(payload.id);
  if (!target || target.deletedAt !== null) return undefined;

  const now = Date.now();
  const deletedIds = collectLiveSubtreeIds(collection.list(), target.id);
  const mutationId = crypto.randomUUID();
  const optimistic: WorkspaceOptimisticOp[] = deletedIds.map((docId) => ({
    collection: DOCUMENTS_COLLECTION,
    op: "patch",
    id: docId,
    patch: {
      deletedAt: now,
      deletedBy: actor.accountId,
      deletedByName: actor.name,
      deleteRootId: target.id,
      updatedAt: now,
    },
    when: [{ field: "deletedAt", op: "eq", value: null }],
  }));

  const confirmed = session
    .mutate({
      mutationId,
      type: DELETE_DOCUMENT_MUTATION,
      payload,
      optimistic,
    })
    .then((output) => deleteDocumentResultSchema.parse(output.result));

  return {
    mutationId,
    document: {
      ...target,
      deletedAt: now,
      deletedBy: actor.accountId,
      deletedByName: actor.name,
      deleteRootId: target.id,
      updatedAt: now,
    },
    deletedIds,
    nestedCount: Math.max(0, deletedIds.length - 1),
    confirmed,
  };
}

export function restoreDocumentOptimistically(
  session: WorkspaceSyncSession,
  id: string,
): RestoreDocumentOptimisticallyHandle | undefined {
  const payload = restoreDocumentInputSchema.parse({ id });
  const collection = session.getCollection(documentsCollectionDescriptor);
  const target = collection.get(payload.id);
  if (!target || target.deletedAt === null) return undefined;

  const now = Date.now();
  const allDocs = collection.list();
  const subtreeDocs = allDocs.filter(
    (doc) =>
      doc.deletedAt !== null &&
      (doc.deleteRootId === target.id || (doc.deleteRootId === null && doc.id === target.id)),
  );
  const restoredIds = subtreeDocs.map((doc) => doc.id);

  let movedToTopLevel = false;
  let formerParentTitle: string | null = null;
  let nextParentId = target.parentId;
  let nextSortKey = target.sortKey;

  if (target.parentId !== null) {
    const formerParent = collection.get(target.parentId);
    if (!formerParent || formerParent.deletedAt !== null) {
      movedToTopLevel = true;
      formerParentTitle = formerParent ? formerParent.title.trim() || "Untitled" : null;
      nextParentId = null;
      nextSortKey = nextSiblingSortKey(session, null);
    }
  }

  const mutationId = crypto.randomUUID();
  const optimistic: WorkspaceOptimisticOp[] = restoredIds.map((docId) => ({
    collection: DOCUMENTS_COLLECTION,
    op: "patch",
    id: docId,
    patch: {
      ...(docId === target.id && movedToTopLevel
        ? { parentId: nextParentId, sortKey: nextSortKey }
        : {}),
      deletedAt: null,
      deletedBy: null,
      deletedByName: null,
      deleteRootId: null,
      updatedAt: now,
    },
  }));

  const confirmed = session
    .mutate({
      mutationId,
      type: RESTORE_DOCUMENT_MUTATION,
      payload,
      optimistic,
    })
    .then((output) => restoreDocumentResultSchema.parse(output.result));

  return {
    mutationId,
    document: {
      ...target,
      parentId: nextParentId,
      sortKey: nextSortKey,
      deletedAt: null,
      deletedBy: null,
      deletedByName: null,
      deleteRootId: null,
      updatedAt: now,
    },
    restoredIds,
    nestedCount: Math.max(0, restoredIds.length - 1),
    movedToTopLevel,
    formerParentTitle,
    confirmed,
  };
}
