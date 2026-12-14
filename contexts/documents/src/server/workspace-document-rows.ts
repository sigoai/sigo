import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  DOCUMENTS_COLLECTION,
  workspaceDocumentListItemSchema,
  type WorkspaceDocumentListItem,
} from "../document-contract.ts";
import { generateTrailingSortKey } from "../document-ids.ts";

// Shared SQLite column projections, event logging, and change emission for Workspace Documents.

export const documentListColumns = `d.id, d.short_id AS shortId, d.parent_id AS parentId, d.sort_key AS sortKey,
  d.project_id AS projectId, d.title, d.icon, d.created_by AS createdBy,
  d.last_edited_by AS lastEditedBy, d.last_edited_at AS lastEditedAt,
  d.deleted_at AS deletedAt, d.deleted_by AS deletedBy, d.deleted_by_name AS deletedByName,
  d.delete_root_id AS deleteRootId, d.created_at AS createdAt, d.updated_at AS updatedAt`;

export const documentReturningColumns = `id, short_id AS shortId, parent_id AS parentId, sort_key AS sortKey,
  project_id AS projectId, title, icon, created_by AS createdBy,
  last_edited_by AS lastEditedBy, last_edited_at AS lastEditedAt,
  deleted_at AS deletedAt, deleted_by AS deletedBy, deleted_by_name AS deletedByName,
  delete_root_id AS deleteRootId, created_at AS createdAt, updated_at AS updatedAt`;

const maxSortKeyRowSchema = z.object({ maxSortKey: z.string().nullable() });

export function readDocumentMeta(tx: SqliteExecutor, id: string): WorkspaceDocumentListItem | null {
  const raw = tx.get(`SELECT ${documentListColumns} FROM documents d WHERE d.id = ?`, id);
  return raw ? workspaceDocumentListItemSchema.parse(raw) : null;
}

export function nextSiblingSortKey(tx: SqliteExecutor, parentId: string | null): string {
  const raw =
    parentId === null
      ? tx.get(
          "SELECT MAX(sort_key) AS maxSortKey FROM documents WHERE parent_id IS NULL AND deleted_at IS NULL",
        )
      : tx.get(
          "SELECT MAX(sort_key) AS maxSortKey FROM documents WHERE parent_id = ? AND deleted_at IS NULL",
          parentId,
        );
  const maxSortKey = raw ? maxSortKeyRowSchema.parse(raw).maxSortKey : null;
  return generateTrailingSortKey(maxSortKey);
}

export function emitDocument(
  ctx: Pick<WorkspaceMutationContext, "emitChange">,
  document: WorkspaceDocumentListItem,
): void {
  ctx.emitChange({
    collection: DOCUMENTS_COLLECTION,
    entityId: document.id,
    op: "upsert",
    payload: document,
  });
}

export function recordDocumentEvent(
  tx: SqliteExecutor,
  input: {
    readonly documentId: string;
    readonly kind: string;
    readonly actorType: "member" | "bot" | "system";
    readonly actorId: string | null;
    readonly onBehalfOf?: string | null | undefined;
    readonly payload: Record<string, unknown>;
    readonly now: number;
  },
): void {
  tx.run(
    `INSERT INTO document_events (id, document_id, kind, actor_type, actor_id, on_behalf_of, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    crypto.randomUUID(),
    input.documentId,
    input.kind,
    input.actorType,
    input.actorId,
    input.onBehalfOf ?? null,
    JSON.stringify(input.payload),
    input.now,
  );
}
