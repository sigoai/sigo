import { z } from "zod";

import {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  GET_DOCUMENT_QUERY,
  LIST_DOCUMENTS_QUERY,
  workspaceDocumentListItemSchema,
  createDocumentInputSchema,
  workspaceDocumentSchema,
} from "../document-contract.ts";
import { WorkspaceStoreError, type WorkspaceContentModule } from "./workspace-store-kernel.ts";

export function createWorkspaceDocumentsModule(): WorkspaceContentModule {
  return {
    name: "documents",
    migrations: {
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
      ],
    },
    mutations: {
      [CREATE_DOCUMENT_MUTATION]: (ctx, payload) => {
        const parsed = createDocumentInputSchema.safeParse(payload);
        if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Document.");
        const { id, title, parentId } = parsed.data;
        if (ctx.tx.get("SELECT id FROM documents WHERE id = ?", id)) {
          throw new WorkspaceStoreError("CONFLICT", "Document ID already exists.");
        }
        if (parentId && !ctx.tx.get("SELECT id FROM documents WHERE id = ?", parentId)) {
          throw new WorkspaceStoreError("NOT_FOUND", "Parent Document not found.");
        }
        const document = {
          id,
          title,
          parentId: parentId ?? null,
          markdown: "",
          createdAt: ctx.now,
          updatedAt: ctx.now,
        };
        ctx.tx.run(
          "INSERT INTO documents (id, title, parent_id, markdown, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
          document.id,
          document.title,
          document.parentId,
          document.markdown,
          document.createdAt,
          document.updatedAt,
        );
        ctx.emitChange({
          collection: DOCUMENTS_COLLECTION,
          entityId: id,
          op: "upsert",
          payload: document,
        });
        return { document };
      },
    },
    queries: {
      [LIST_DOCUMENTS_QUERY]: ({ store }) =>
        store
          .all(
            `SELECT id, title, parent_id AS parentId, created_at AS createdAt, updated_at AS updatedAt
         FROM documents ORDER BY title COLLATE NOCASE, id`,
          )
          .map((raw) => workspaceDocumentListItemSchema.parse(raw)),
      [GET_DOCUMENT_QUERY]: ({ store }, input) => {
        const id = z.uuid().parse(input);
        const raw = store.get(
          `SELECT id, title, parent_id AS parentId, markdown,
          created_at AS createdAt, updated_at AS updatedAt FROM documents WHERE id = ?`,
          id,
        );
        return raw ? workspaceDocumentSchema.parse(raw) : null;
      },
    },
    readSnapshot: (tx) => [
      {
        collection: DOCUMENTS_COLLECTION,
        items: tx
          .all(`SELECT id, title, parent_id AS parentId, markdown,
        created_at AS createdAt, updated_at AS updatedAt FROM documents ORDER BY id`)
          .map((raw) => workspaceDocumentSchema.parse(raw)),
      },
    ],
    bodyAdapters: [
      {
        entityType: "document",
        getBodyState(tx, id, kind) {
          const exists =
            kind === "body" && Boolean(tx.get("SELECT id FROM documents WHERE id = ?", id));
          return { exists, deleted: false, seedMarkdown: null };
        },
        applyBodyMarkdownSnapshot(ctx, { entityId, bodyKind, markdown }) {
          if (bodyKind !== "body") return;
          const raw = ctx.tx.get(
            `SELECT id, title, parent_id AS parentId, markdown,
          created_at AS createdAt, updated_at AS updatedAt FROM documents WHERE id = ?`,
            entityId,
          );
          if (!raw) return;
          const current = workspaceDocumentSchema.parse(raw);
          if (current.markdown === markdown) return;
          const document = { ...current, markdown, updatedAt: ctx.now };
          ctx.tx.run(
            "UPDATE documents SET markdown = ?, updated_at = ? WHERE id = ?",
            markdown,
            ctx.now,
            entityId,
          );
          ctx.emitChange({
            collection: DOCUMENTS_COLLECTION,
            entityId,
            op: "upsert",
            payload: document,
          });
        },
      },
    ],
  };
}
