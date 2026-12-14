import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import type { WorkspaceMutateOutput } from "@sigo/workspaces/contract";

import {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  MOVE_DOCUMENT_MUTATION,
  SET_DOCUMENT_ICON_MUTATION,
  SET_DOCUMENT_PROJECT_MUTATION,
  createDocumentInputSchema,
  createWorkspaceDocumentListItem,
  moveDocumentInputSchema,
  setDocumentIconInputSchema,
  setDocumentProjectInputSchema,
  type CreateDocumentInput,
  type MoveDocumentInput,
  type SetDocumentIconInput,
  type SetDocumentProjectInput,
} from "../document-contract.ts";
import { generateTrailingSortKey } from "../document-ids.ts";
import { documentsCollectionDescriptor } from "./document-collections.ts";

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
