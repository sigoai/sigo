import type { SqliteExecutor } from "@sigo/sqlite-store";

import {
  createWorkspaceDocumentListItem,
  type WorkspaceDocumentListItem,
} from "../document-contract.ts";
import { createDocumentId, documentShortIdFromId } from "../document-ids.ts";
import { upsertDocumentSearchIndex } from "./document-search-index.ts";
import { replaceDocumentBacklinksForSource } from "./workspace-document-backlinks.ts";
import { nextSiblingSortKey, recordDocumentEvent } from "./workspace-document-rows.ts";

export function insertDocument(
  tx: SqliteExecutor,
  document: WorkspaceDocumentListItem,
  markdown: string,
): void {
  tx.run(
    `INSERT INTO documents (
             id, short_id, parent_id, sort_key, project_id, title, icon,
             created_by, last_edited_by, last_edited_at,
             deleted_at, deleted_by, deleted_by_name, delete_root_id,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?)`,
    document.id,
    document.shortId,
    document.parentId,
    document.sortKey,
    document.projectId,
    document.title,
    document.icon,
    document.createdBy,
    document.lastEditedBy,
    document.lastEditedAt,
    document.createdAt,
    document.updatedAt,
  );
  tx.run(
    `INSERT INTO document_contents (
             document_id, markdown, plain_text, block_count, word_count, revision_number, updated_at
           ) VALUES (?, ?, ?, ?, ?, 0, ?)`,
    document.id,
    markdown,
    markdown,
    markdown.trim() ? 1 : 0,
    markdown.trim() ? markdown.trim().split(/\s+/).length : 0,
    document.updatedAt,
  );
  upsertDocumentSearchIndex(tx, {
    documentId: document.id,
    title: document.title,
    plainText: markdown,
  });
}

// The source Project may be in Trash. Its root Document follows the same restore and purge rules.
export function importProjectDocument(
  tx: SqliteExecutor,
  project: { id: string; name: string; markdown: string },
  now: number,
): WorkspaceDocumentListItem {
  let id = createDocumentId(now);
  while (
    tx.get("SELECT 1 FROM documents WHERE id = ? OR short_id = ?", id, documentShortIdFromId(id))
  ) {
    id = createDocumentId(now);
  }
  const document = createWorkspaceDocumentListItem(
    {
      id,
      title: project.name,
      projectId: project.id,
      sortKey: nextSiblingSortKey(tx, null),
    },
    now,
  );
  insertDocument(tx, document, project.markdown);
  recordDocumentEvent(tx, {
    documentId: id,
    kind: "created",
    actorType: "system",
    actorId: null,
    payload: { parentId: null, projectId: project.id, title: project.name },
    now,
  });
  replaceDocumentBacklinksForSource(tx, {
    sourceType: "document",
    sourceId: id,
    markdown: project.markdown,
    now,
  });
  return document;
}
