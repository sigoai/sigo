import type { NamespaceMigrationSet } from "@sigo/sqlite-store";
import { z } from "zod";

import { DOCUMENTS_COLLECTION } from "../document-contract.ts";
import { segmentDocumentSearchText } from "../document-search-tokenizer.ts";

// Forward-only SQLite migrations for the `documents` namespace in `WorkspaceStore` (ADR-0069).
// Every table, index, and trigger uses the `document_` prefix (or the primary table name `documents`).

const searchBackfillRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  plainText: z.string(),
});

export const DOCUMENTS_MIGRATIONS: NamespaceMigrationSet = {
  namespace: "documents",
  prefix: "document_",
  primaryTable: DOCUMENTS_COLLECTION,
  migrations: [
    {
      version: 1,
      name: "create_workspace_documents",
      sql: `
        CREATE TABLE document_items (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          parent_id TEXT REFERENCES document_items(id),
          markdown TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `,
    },
    {
      version: 2,
      name: "rename_document_items_to_documents",
      sql: `
        ALTER TABLE document_items RENAME TO documents;
      `,
    },
    {
      version: 3,
      name: "add_document_project",
      sql: "ALTER TABLE documents ADD COLUMN project_id TEXT",
    },
    {
      version: 4,
      name: "rebuild_documents_for_collab_tree",
      sql: `
        CREATE TABLE document_v4_next (
          id TEXT PRIMARY KEY,
          short_id TEXT NOT NULL,
          parent_id TEXT,
          sort_key TEXT NOT NULL,
          project_id TEXT CHECK (project_id IS NULL OR parent_id IS NULL),
          title TEXT NOT NULL,
          icon TEXT,
          created_by TEXT,
          last_edited_by TEXT,
          last_edited_at INTEGER,
          deleted_at INTEGER,
          deleted_by TEXT,
          deleted_by_name TEXT,
          delete_root_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE document_contents (
          document_id TEXT PRIMARY KEY,
          markdown TEXT NOT NULL DEFAULT '',
          plain_text TEXT NOT NULL DEFAULT '',
          block_count INTEGER NOT NULL DEFAULT 0,
          word_count INTEGER NOT NULL DEFAULT 0,
          revision_number INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE document_events (
          id TEXT PRIMARY KEY,
          document_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          actor_type TEXT NOT NULL,
          actor_id TEXT,
          on_behalf_of TEXT,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        INSERT INTO document_v4_next (
          id, short_id, parent_id, sort_key, project_id, title, icon,
          created_by, last_edited_by, last_edited_at,
          deleted_at, deleted_by, deleted_by_name, delete_root_id,
          created_at, updated_at
        )
        SELECT
          id,
          lower(substr(replace(id, '-', ''), -12)),
          parent_id,
          'a' || printf('%06d', row_number() OVER (PARTITION BY parent_id ORDER BY title COLLATE NOCASE, id)),
          CASE WHEN parent_id IS NULL THEN project_id ELSE NULL END,
          title,
          NULL,
          NULL,
          NULL,
          updated_at,
          NULL,
          NULL,
          NULL,
          NULL,
          created_at,
          updated_at
        FROM documents;

        INSERT INTO document_contents (
          document_id, markdown, plain_text, block_count, word_count, revision_number, updated_at
        )
        SELECT
          id,
          markdown,
          markdown,
          CASE WHEN length(trim(markdown)) > 0 THEN 1 ELSE 0 END,
          0,
          0,
          updated_at
        FROM documents;

        UPDATE documents SET parent_id = NULL;
        DROP TABLE documents;
        ALTER TABLE document_v4_next RENAME TO documents;

        CREATE INDEX document_parent_sort_idx
          ON documents (parent_id, sort_key, id)
          WHERE deleted_at IS NULL;
        CREATE UNIQUE INDEX document_short_id_idx ON documents (short_id);
        CREATE INDEX document_project_idx ON documents (project_id);
        CREATE INDEX document_deleted_at_idx ON documents (deleted_at);
        CREATE INDEX document_delete_root_idx ON documents (delete_root_id);
        CREATE INDEX document_events_document_idx ON document_events (document_id, created_at);
      `,
    },
    {
      version: 5,
      name: "create_document_search_fts5",
      sql: (tx) => {
        tx.exec(`
          CREATE VIRTUAL TABLE document_search USING fts5(
            document_id UNINDEXED,
            title,
            body,
            tokenize = 'unicode61 remove_diacritics 2'
          );

          CREATE TRIGGER document_search_on_purge
          AFTER DELETE ON documents
          BEGIN
            DELETE FROM document_search WHERE document_id = OLD.id;
          END;
        `);
        const rows = tx.all(`
          SELECT d.id, d.title, COALESCE(c.plain_text, '') AS plainText
          FROM documents d
          LEFT JOIN document_contents c ON c.document_id = d.id
          WHERE d.deleted_at IS NULL
        `);
        for (const raw of rows) {
          const row = searchBackfillRowSchema.parse(raw);
          tx.run(
            "INSERT INTO document_search (document_id, title, body) VALUES (?, ?, ?)",
            row.id,
            segmentDocumentSearchText(row.title),
            segmentDocumentSearchText(row.plainText),
          );
        }
        return "";
      },
    },
    {
      version: 6,
      name: "create_document_backlinks",
      sql: `
        CREATE TABLE document_backlinks (
          target_document_id TEXT NOT NULL,
          source_type TEXT NOT NULL CHECK (source_type IN ('document', 'task', 'project')),
          source_id TEXT NOT NULL,
          excerpt TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (target_document_id, source_type, source_id)
        );

        CREATE INDEX document_backlinks_source_idx
          ON document_backlinks (source_type, source_id);

        CREATE INDEX document_backlinks_target_idx
          ON document_backlinks (target_document_id, updated_at DESC);
      `,
    },
    {
      version: 7,
      name: "document_comment_anchors",
      sql: `
  CREATE TABLE document_comment_anchors (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    anchor_json TEXT NOT NULL
  );
  CREATE INDEX document_comment_anchors_document_idx ON document_comment_anchors(document_id);
  `,
    },
  ],
};
