import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  GET_DOCUMENT_QUERY,
  LIST_DOCUMENTS_QUERY,
  SET_DOCUMENT_PROJECT_MUTATION,
  createDocumentInputSchema,
  createWorkspaceDocument,
  setDocumentProjectInputSchema,
  workspaceDocumentListItemSchema,
  workspaceDocumentSchema,
  type WorkspaceDocument,
} from "../document-contract.ts";
import { readActiveProject } from "./workspace-projects.ts";
import {
  WorkspaceStoreError,
  type WorkspaceContentModule,
  type WorkspaceMutationContext,
} from "./workspace-store-kernel.ts";

const documentListColumns = `id, title, parent_id AS parentId, project_id AS projectId,
  created_at AS createdAt, updated_at AS updatedAt`;
const documentColumns = `${documentListColumns}, markdown`;

function readDocument(tx: SqliteExecutor, id: string): WorkspaceDocument | null {
  const raw = tx.get(`SELECT ${documentColumns} FROM documents WHERE id = ?`, id);
  return raw ? workspaceDocumentSchema.parse(raw) : null;
}

function assertActiveProject(tx: SqliteExecutor, projectId: string): void {
  if (!readActiveProject(tx, projectId)) {
    throw new WorkspaceStoreError("NOT_FOUND", "No active Project matches that ID.");
  }
}

function emitDocument(
  ctx: Pick<WorkspaceMutationContext, "emitChange">,
  document: WorkspaceDocument,
): void {
  ctx.emitChange({
    collection: DOCUMENTS_COLLECTION,
    entityId: document.id,
    op: "upsert",
    payload: document,
  });
}

export function createWorkspaceDocumentsModule(): WorkspaceContentModule {
  return {
    name: "documents",
    onClearProjectReferences: (ctx, projectId) => {
      const rows = ctx.tx.all(
        `UPDATE documents SET project_id = NULL WHERE project_id = ? RETURNING ${documentColumns}`,
        projectId,
      );
      for (const row of rows) emitDocument(ctx, workspaceDocumentSchema.parse(row));
    },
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
        {
          version: 3,
          name: "add_document_project",
          sql: "ALTER TABLE documents ADD COLUMN project_id TEXT",
        },
      ],
    },
    mutations: {
      [CREATE_DOCUMENT_MUTATION]: (ctx, payload) => {
        const parsed = createDocumentInputSchema.safeParse(payload);
        if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Document.");
        const { id, parentId, projectId } = parsed.data;
        if (parentId && projectId) {
          throw new WorkspaceStoreError(
            "INVALID_MUTATION",
            "Child Documents follow their root Document.",
          );
        }
        if (projectId) assertActiveProject(ctx.tx, projectId);
        if (ctx.tx.get("SELECT id FROM documents WHERE id = ?", id)) {
          throw new WorkspaceStoreError("CONFLICT", "Document ID already exists.");
        }
        if (parentId && !ctx.tx.get("SELECT id FROM documents WHERE id = ?", parentId)) {
          throw new WorkspaceStoreError("NOT_FOUND", "Parent Document not found.");
        }
        const document = createWorkspaceDocument(parsed.data, ctx.now);
        ctx.tx.run(
          "INSERT INTO documents (id, title, parent_id, project_id, markdown, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          document.id,
          document.title,
          document.parentId,
          document.projectId,
          document.markdown,
          document.createdAt,
          document.updatedAt,
        );
        emitDocument(ctx, document);
        return { document };
      },
      [SET_DOCUMENT_PROJECT_MUTATION]: (ctx, payload) => {
        const parsed = setDocumentProjectInputSchema.safeParse(payload);
        if (!parsed.success) {
          throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Document Project.");
        }
        const { id, projectId } = parsed.data;
        const current = readDocument(ctx.tx, id);
        if (!current) throw new WorkspaceStoreError("NOT_FOUND", "Document not found.");
        if (current.parentId !== null) {
          throw new WorkspaceStoreError(
            "INVALID_MUTATION",
            "Child Documents follow their root Document.",
          );
        }
        if (projectId !== null) assertActiveProject(ctx.tx, projectId);
        if (current.projectId === projectId) return { document: current };

        const document = { ...current, projectId };
        ctx.tx.run("UPDATE documents SET project_id = ? WHERE id = ?", projectId, id);
        emitDocument(ctx, document);
        return { document };
      },
    },
    queries: {
      [LIST_DOCUMENTS_QUERY]: ({ store }) =>
        store
          .all(`SELECT ${documentListColumns} FROM documents ORDER BY title COLLATE NOCASE, id`)
          .map((raw) => workspaceDocumentListItemSchema.parse(raw)),
      [GET_DOCUMENT_QUERY]: ({ store }, input) => readDocument(store, z.uuid().parse(input)),
    },
    readSnapshot: (tx) => [
      {
        collection: DOCUMENTS_COLLECTION,
        items: tx
          .all(`SELECT ${documentColumns} FROM documents ORDER BY id`)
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
          const current = readDocument(ctx.tx, entityId);
          if (!current || current.markdown === markdown) return;
          const document = { ...current, markdown, updatedAt: ctx.now };
          ctx.tx.run(
            "UPDATE documents SET markdown = ?, updated_at = ? WHERE id = ?",
            markdown,
            ctx.now,
            entityId,
          );
          emitDocument(ctx, document);
        },
      },
    ],
  };
}
