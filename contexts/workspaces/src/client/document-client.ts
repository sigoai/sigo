import {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  SET_DOCUMENT_PROJECT_MUTATION,
  createDocumentInputSchema,
  createWorkspaceDocument,
  setDocumentProjectInputSchema,
  type CreateDocumentInput,
  type SetDocumentProjectInput,
  type WorkspaceDocumentListItem,
} from "../document-contract.ts";
import type { WorkspaceMutateOutput } from "../sync-contract.ts";
import { documentsCollectionDescriptor } from "./workspace-content-collections.ts";
import type { WorkspaceSyncSession } from "./workspace-sync-client.ts";

function mutateDocument(
  session: WorkspaceSyncSession,
  type: typeof CREATE_DOCUMENT_MUTATION | typeof SET_DOCUMENT_PROJECT_MUTATION,
  payload: CreateDocumentInput | SetDocumentProjectInput,
  item: WorkspaceDocumentListItem,
) {
  return session.mutate({
    mutationId: crypto.randomUUID(),
    type,
    payload,
    optimistic: [{ collection: DOCUMENTS_COLLECTION, op: "upsert", item }],
  });
}

export function createDocumentOptimistically(
  session: WorkspaceSyncSession,
  input: CreateDocumentInput,
): Promise<WorkspaceMutateOutput> {
  const payload = createDocumentInputSchema.parse(input);
  return mutateDocument(
    session,
    CREATE_DOCUMENT_MUTATION,
    payload,
    createWorkspaceDocument(payload, Date.now()),
  );
}

export function setDocumentProjectOptimistically(
  session: WorkspaceSyncSession,
  input: SetDocumentProjectInput,
): Promise<WorkspaceMutateOutput> | undefined {
  const payload = setDocumentProjectInputSchema.parse(input);
  const current = session.getCollection(documentsCollectionDescriptor).get(payload.id);
  if (!current || current.parentId !== null) return;
  return mutateDocument(session, SET_DOCUMENT_PROJECT_MUTATION, payload, {
    ...current,
    projectId: payload.projectId,
  });
}
