import {
  DOCUMENT_COMMENT_ANCHORS_COLLECTION,
  documentCommentAnchorRowSchema,
  type DocumentCommentAnchorRow,
} from "@sigo/comments/contract";
import type { DocumentComments } from "@sigo/comments/server";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import { WorkspaceStoreError } from "@sigo/workspaces/server";

import { readDocumentMeta } from "./workspace-document-rows.ts";

export const documentComments: DocumentComments = {
  describe(tx, id) {
    const doc = readDocumentMeta(tx, id);
    return doc?.deletedAt === null
      ? { kind: "document", id, title: doc.title || "Untitled" }
      : null;
  },
  requireLive(ctx, id) {
    const document = readDocumentMeta(ctx.tx, id);
    if (!document) throw new WorkspaceStoreError("NOT_FOUND", "Document not found.");
    if (document.deletedAt !== null)
      throw new WorkspaceStoreError("CONFLICT", "Restore this Document before commenting.");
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

export function readDocumentCommentAnchors(tx: SqliteExecutor): {
  collection: string;
  items: DocumentCommentAnchorRow[];
} {
  return {
    collection: DOCUMENT_COMMENT_ANCHORS_COLLECTION,
    items: tx
      .all(
        "SELECT id,document_id AS documentId,anchor_json FROM document_comment_anchors ORDER BY document_id",
      )
      .map((row) =>
        documentCommentAnchorRowSchema.parse({
          ...row,
          anchor: JSON.parse(String(row["anchor_json"])),
        }),
      ),
  };
}
