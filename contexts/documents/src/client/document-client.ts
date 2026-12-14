import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import type { WorkspaceMutateOutput } from "@sigo/workspaces/contract";

import {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  SET_DOCUMENT_PROJECT_MUTATION,
  createDocumentInputSchema,
  createWorkspaceDocument,
  setDocumentProjectInputSchema,
  type CreateDocumentInput,
  type SetDocumentProjectInput,
} from "../document-contract.ts";
import { documentsCollectionDescriptor } from "./document-collections.ts";

export function createDocumentOptimistically(
  session: WorkspaceSyncSession,
  input: CreateDocumentInput,
): Promise<WorkspaceMutateOutput> {
  const payload = createDocumentInputSchema.parse(input);
  return session.mutate({
    mutationId: crypto.randomUUID(),
    type: CREATE_DOCUMENT_MUTATION,
    payload,
    optimistic: [
      {
        collection: DOCUMENTS_COLLECTION,
        op: "upsert",
        item: createWorkspaceDocument(payload, Date.now()),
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
