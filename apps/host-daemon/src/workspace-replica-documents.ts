import {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  createDocumentResultSchema,
  createWorkspaceDocument,
  workspaceDocumentListItemSchema,
  workspaceDocumentSchema,
  type WorkspaceDocument,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { Workspace } from "@sigo/workspaces/contract";
import { z } from "zod";

import type { ReplicaDocumentsRead, WorkspaceReplicaRead } from "./workspace-replica-contract.ts";
import { mutationOverlay } from "./workspace-replica-outbox.ts";

const dataRow = z.object({ data: z.string().transform((value): unknown => JSON.parse(value)) });

function queuedDocuments(
  tx: SqliteExecutor,
  scope: string,
  workspace: Workspace,
  sequence: number,
): Map<string, WorkspaceDocument> {
  const documents = new Map<string, WorkspaceDocument>();
  if (workspace.role === "guest") return documents;
  for (const entry of mutationOverlay(tx, scope, workspace.id, sequence)) {
    if (entry.mutation.type !== CREATE_DOCUMENT_MUTATION) continue;
    const input = entry.mutation.payload;
    const confirmed = createDocumentResultSchema.safeParse(entry.result);
    documents.set(
      input.id,
      confirmed.success ? confirmed.data.document : createWorkspaceDocument(input, entry.queued_at),
    );
  }
  return documents;
}

export function readProjectedDocuments(
  tx: SqliteExecutor,
  scope: string,
  workspace: Workspace,
  checkpoint: { seq: number; synced_at: number },
  input: Extract<WorkspaceReplicaRead, { action: "document_list" | "document_view" }>,
): ReplicaDocumentsRead | undefined {
  const cache = {
    syncedAt: checkpoint.synced_at,
    ageMs: Math.max(0, Date.now() - checkpoint.synced_at),
  };
  const queued = queuedDocuments(tx, scope, workspace, checkpoint.seq);
  if (input.action === "document_view") {
    const raw = tx.get(
      "SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ? AND id = ?",
      scope,
      workspace.id,
      DOCUMENTS_COLLECTION,
      input.documentId,
    );
    const document = raw
      ? workspaceDocumentSchema.parse(dataRow.parse(raw).data)
      : queued.get(input.documentId);
    return document && { type: "document_view", workspace, document, cache };
  }
  const documents = new Map<string, WorkspaceDocumentListItem>();
  for (const document of queued.values()) {
    documents.set(document.id, workspaceDocumentListItemSchema.parse(document));
  }
  const rows = tx.all(
    "SELECT json_remove(data, '$.markdown') AS data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ?",
    scope,
    workspace.id,
    DOCUMENTS_COLLECTION,
  );
  for (const row of rows) {
    const item = workspaceDocumentListItemSchema.parse(dataRow.parse(row).data);
    documents.set(item.id, item);
  }
  return { type: "document_list", workspace, documents: [...documents.values()], cache };
}
