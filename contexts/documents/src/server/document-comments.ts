import {
  DOCUMENT_COMMENT_ANCHORS_COLLECTION,
  documentCommentAnchorRowSchema,
  type DocumentCommentAnchorRow,
} from "@sigo/comments/contract";
import type { DocumentComments } from "@sigo/comments/server";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import { WorkspaceStoreError, type WorkspaceSystemTxContext } from "@sigo/workspaces/server";

import type { DeletedDocumentConflictData } from "../document-contract.ts";
import { readDocumentMeta } from "./workspace-document-rows.ts";

// Documents also run independently of the discussion module.
export function hasDiscussions(tx: SqliteExecutor): boolean {
  return !!tx.get("SELECT 1 FROM sqlite_master WHERE name='comment_followers'");
}

export const documentComments: DocumentComments = {
  describe(tx, id) {
    const doc = readDocumentMeta(tx, id);
    return doc?.deletedAt === null
      ? { kind: "document", id, title: doc.title || "Untitled" }
      : null;
  },
  anchor(tx, documentId, threadId) {
    const row = tx.get(
      "SELECT anchor_json FROM document_comment_anchors WHERE document_id=? AND id=?",
      documentId,
      threadId,
    );
    if (!row) return null;
    return documentCommentAnchorRowSchema.parse({
      documentId,
      id: threadId,
      anchor: JSON.parse(String(row["anchor_json"])),
    }).anchor;
  },
  requireLive(ctx, id) {
    const document = readDocumentMeta(ctx.tx, id);
    if (!document) throw new WorkspaceStoreError("NOT_FOUND", "Document not found.");
    if (document.deletedAt !== null) {
      const data: DeletedDocumentConflictData = { reason: "document_deleted", documentId: id };
      throw new WorkspaceStoreError(
        "CONFLICT",
        "This Document was deleted. Restore it before commenting.",
        data,
      );
    }
    return { title: document.title, identifier: document.shortId };
  },
  started(ctx, documentId, id, anchor) {
    ctx.tx.run(
      "INSERT INTO document_comment_anchors(id,document_id,anchor_json) VALUES(?,?,?)",
      id,
      documentId,
      JSON.stringify(anchor),
    );
    ctx.emitChange({
      collection: DOCUMENT_COMMENT_ANCHORS_COLLECTION,
      entityId: id,
      op: "upsert",
      payload: { id, documentId, anchor },
    });
  },
};

export function readDocumentCommentAnchors(
  tx: SqliteExecutor,
  documentId?: string,
): {
  collection: string;
  items: DocumentCommentAnchorRow[];
} {
  return {
    collection: DOCUMENT_COMMENT_ANCHORS_COLLECTION,
    items: tx
      .all(
        "SELECT id,document_id AS documentId,anchor_json FROM document_comment_anchors " +
          (documentId !== undefined ? "WHERE document_id=?" : "ORDER BY document_id"),
        ...(documentId !== undefined ? [documentId] : []),
      )
      .map((row) =>
        documentCommentAnchorRowSchema.parse({
          ...row,
          anchor: JSON.parse(String(row["anchor_json"])),
        }),
      ),
  };
}

export interface DocumentAnchorChange {
  id: string;
  before: DocumentCommentAnchorRow["anchor"];
  anchor: DocumentCommentAnchorRow["anchor"];
}

/** A late settle must never recreate a purged row or replace a newer generation. */
export function updateDocumentCommentAnchors(
  ctx: WorkspaceSystemTxContext,
  documentId: string,
  changes: readonly DocumentAnchorChange[],
): void {
  for (const { id, before, anchor } of changes) {
    const payload = documentCommentAnchorRowSchema.parse({ id, documentId, anchor });
    const result = ctx.tx.run(
      "UPDATE document_comment_anchors SET anchor_json=? WHERE id=? AND document_id=? AND anchor_json=?",
      JSON.stringify(payload.anchor),
      id,
      documentId,
      JSON.stringify(before),
    );
    if (result.changes)
      ctx.emitChange({
        collection: DOCUMENT_COMMENT_ANCHORS_COLLECTION,
        entityId: id,
        op: "upsert",
        payload,
      });
  }
}
