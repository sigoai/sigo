import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  readActiveProject,
  WorkspaceStoreError,
  type WorkspaceContentModule,
  type WorkspaceMutationContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

import {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  GET_DOCUMENT_QUERY,
  LIST_DOCUMENTS_QUERY,
  SET_DOCUMENT_PROJECT_MUTATION,
  createDocumentInputSchema,
  createWorkspaceDocumentListItem,
  setDocumentProjectInputSchema,
  workspaceDocumentListItemSchema,
  workspaceDocumentSchema,
  type WorkspaceDocument,
  type WorkspaceDocumentListItem,
} from "../document-contract.ts";
import { documentShortIdFromId, generateTrailingSortKey } from "../document-ids.ts";
import { DOCUMENTS_MIGRATIONS } from "./workspace-documents-migrations.ts";

const documentListColumns = `d.id, d.short_id AS shortId, d.parent_id AS parentId, d.sort_key AS sortKey,
  d.project_id AS projectId, d.title, d.icon, d.created_by AS createdBy,
  d.last_edited_by AS lastEditedBy, d.last_edited_at AS lastEditedAt,
  d.deleted_at AS deletedAt, d.deleted_by AS deletedBy, d.deleted_by_name AS deletedByName,
  d.delete_root_id AS deleteRootId, d.created_at AS createdAt, d.updated_at AS updatedAt`;

const documentReturningColumns = `id, short_id AS shortId, parent_id AS parentId, sort_key AS sortKey,
  project_id AS projectId, title, icon, created_by AS createdBy,
  last_edited_by AS lastEditedBy, last_edited_at AS lastEditedAt,
  deleted_at AS deletedAt, deleted_by AS deletedBy, deleted_by_name AS deletedByName,
  delete_root_id AS deleteRootId, created_at AS createdAt, updated_at AS updatedAt`;

const documentWithContentColumns = `${documentListColumns},
  COALESCE(c.markdown, '') AS markdown,
  COALESCE(c.plain_text, '') AS plainText,
  COALESCE(c.block_count, 0) AS blockCount,
  COALESCE(c.word_count, 0) AS wordCount,
  COALESCE(c.revision_number, 0) AS revisionNumber`;

const maxSortKeyRowSchema = z.object({ maxSortKey: z.string().nullable() });
const bodyStateRowSchema = z.object({ title: z.string(), deletedAt: z.number().int().nullable() });

function readDocumentMeta(tx: SqliteExecutor, id: string): WorkspaceDocumentListItem | null {
  const raw = tx.get(`SELECT ${documentListColumns} FROM documents d WHERE d.id = ?`, id);
  return raw ? workspaceDocumentListItemSchema.parse(raw) : null;
}

function readDocumentWithContent(tx: SqliteExecutor, id: string): WorkspaceDocument | null {
  const raw = tx.get(
    `SELECT ${documentWithContentColumns}
     FROM documents d
     LEFT JOIN document_contents c ON c.document_id = d.id
     WHERE d.id = ? AND d.deleted_at IS NULL`,
    id,
  );
  return raw ? workspaceDocumentSchema.parse(raw) : null;
}

function nextSiblingSortKey(tx: SqliteExecutor, parentId: string | null): string {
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

function assertActiveProject(tx: SqliteExecutor, projectId: string): void {
  if (!readActiveProject(tx, projectId)) {
    throw new WorkspaceStoreError("NOT_FOUND", "No active Project matches that ID.");
  }
}

function emitDocument(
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

function recordDocumentEvent(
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

export function createWorkspaceDocumentsModule(): WorkspaceContentModule {
  return {
    name: "documents",
    onClearProjectReferences: (ctx, projectId) => {
      const rows = ctx.tx.all(
        `UPDATE documents SET project_id = NULL WHERE project_id = ? RETURNING ${documentReturningColumns}`,
        projectId,
      );
      for (const row of rows) emitDocument(ctx, workspaceDocumentListItemSchema.parse(row));
    },
    migrations: DOCUMENTS_MIGRATIONS,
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
        const shortId = documentShortIdFromId(id);
        if (ctx.tx.get("SELECT id FROM documents WHERE id = ? OR short_id = ?", id, shortId)) {
          throw new WorkspaceStoreError("CONFLICT", "Document ID already exists.");
        }
        if (parentId) {
          const parent = ctx.tx.get(
            "SELECT id FROM documents WHERE id = ? AND deleted_at IS NULL",
            parentId,
          );
          if (!parent) {
            throw new WorkspaceStoreError("NOT_FOUND", "Parent Document not found.");
          }
        }
        const sortKey = parsed.data.sortKey ?? nextSiblingSortKey(ctx.tx, parentId ?? null);
        const document = createWorkspaceDocumentListItem(
          { ...parsed.data, sortKey },
          ctx.now,
          ctx.actorAccountId,
        );
        ctx.tx.run(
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
        ctx.tx.run(
          `INSERT INTO document_contents (
             document_id, markdown, plain_text, block_count, word_count, revision_number, updated_at
           ) VALUES (?, '', '', 0, 0, 0, ?)`,
          document.id,
          ctx.now,
        );
        recordDocumentEvent(ctx.tx, {
          documentId: document.id,
          kind: "created",
          actorType: "member",
          actorId: ctx.actorAccountId,
          payload: {
            parentId: document.parentId,
            projectId: document.projectId,
            title: document.title,
          },
          now: ctx.now,
        });
        emitDocument(ctx, document);
        return { document };
      },
      [SET_DOCUMENT_PROJECT_MUTATION]: (ctx, payload) => {
        const parsed = setDocumentProjectInputSchema.safeParse(payload);
        if (!parsed.success) {
          throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Document Project.");
        }
        const { id, projectId } = parsed.data;
        const current = readDocumentMeta(ctx.tx, id);
        if (!current || current.deletedAt !== null) {
          throw new WorkspaceStoreError("NOT_FOUND", "Document not found.");
        }
        if (current.parentId !== null) {
          throw new WorkspaceStoreError(
            "INVALID_MUTATION",
            "Child Documents follow their root Document.",
          );
        }
        if (projectId !== null) assertActiveProject(ctx.tx, projectId);
        if (current.projectId === projectId) return { document: current };

        const document: WorkspaceDocumentListItem = { ...current, projectId };
        ctx.tx.run("UPDATE documents SET project_id = ? WHERE id = ?", projectId, id);
        recordDocumentEvent(ctx.tx, {
          documentId: id,
          kind: "project_changed",
          actorType: "member",
          actorId: ctx.actorAccountId,
          payload: { previousProjectId: current.projectId, projectId },
          now: ctx.now,
        });
        emitDocument(ctx, document);
        return { document };
      },
    },
    queries: {
      [LIST_DOCUMENTS_QUERY]: ({ store }) =>
        store
          .all(
            `SELECT ${documentListColumns}
             FROM documents d
             WHERE d.deleted_at IS NULL
             ORDER BY d.parent_id NULLS FIRST, d.sort_key, d.id`,
          )
          .map((raw) => workspaceDocumentListItemSchema.parse(raw)),
      [GET_DOCUMENT_QUERY]: ({ store }, input) =>
        readDocumentWithContent(store, z.uuid().parse(input)),
    },
    readSnapshot: (tx) => [
      {
        collection: DOCUMENTS_COLLECTION,
        items: tx
          .all(`SELECT ${documentListColumns} FROM documents d ORDER BY d.id`)
          .map((raw) => workspaceDocumentListItemSchema.parse(raw)),
      },
    ],
    bodyAdapters: [
      {
        entityType: "document",
        getBodyState(tx, id, kind) {
          if (kind !== "body") {
            return { exists: false, deleted: false, seedMarkdown: null, seedTitle: null };
          }
          const raw = tx.get(
            "SELECT title, deleted_at AS deletedAt FROM documents WHERE id = ?",
            id,
          );
          if (!raw) {
            return { exists: false, deleted: false, seedMarkdown: null, seedTitle: null };
          }
          const row = bodyStateRowSchema.parse(raw);
          return {
            exists: true,
            deleted: row.deletedAt !== null,
            seedMarkdown: null,
            seedTitle: row.title.trim().length > 0 ? row.title : null,
          };
        },
        applyBodyMarkdownSnapshot(ctx, input) {
          if (input.bodyKind !== "body") return;
          const current = readDocumentMeta(ctx.tx, input.entityId);
          if (!current) return;

          const plainText = input.plainText ?? input.markdown;
          const blockCount = input.blockCount ?? (input.markdown.trim().length > 0 ? 1 : 0);
          const wordCount =
            input.wordCount ??
            (plainText.trim().length > 0 ? plainText.trim().split(/\s+/).length : 0);

          ctx.tx.run(
            `INSERT INTO document_contents (
               document_id, markdown, plain_text, block_count, word_count, revision_number, updated_at
             ) VALUES (?, ?, ?, ?, ?, 0, ?)
             ON CONFLICT(document_id) DO UPDATE SET
               markdown = excluded.markdown,
               plain_text = excluded.plain_text,
               block_count = excluded.block_count,
               word_count = excluded.word_count,
               updated_at = excluded.updated_at`,
            input.entityId,
            input.markdown,
            plainText,
            blockCount,
            wordCount,
            ctx.now,
          );

          const nextTitle =
            input.title !== undefined ? input.title.trim().slice(0, 256) : current.title;
          const nextLastEditedBy =
            input.lastEditedBy !== undefined ? input.lastEditedBy : current.lastEditedBy;
          const nextLastEditedAt =
            input.lastEditedAt !== undefined && input.lastEditedAt !== null
              ? input.lastEditedAt
              : ctx.now;
          const metadataChanged =
            nextTitle !== current.title ||
            nextLastEditedBy !== current.lastEditedBy ||
            nextLastEditedAt !== current.lastEditedAt;
          if (!metadataChanged) return;

          const document: WorkspaceDocumentListItem = {
            ...current,
            title: nextTitle,
            lastEditedBy: nextLastEditedBy,
            lastEditedAt: nextLastEditedAt,
            updatedAt: ctx.now,
          };
          ctx.tx.run(
            `UPDATE documents
             SET title = ?, last_edited_by = ?, last_edited_at = ?, updated_at = ?
             WHERE id = ?`,
            document.title,
            document.lastEditedBy,
            document.lastEditedAt,
            document.updatedAt,
            document.id,
          );
          emitDocument(ctx, document);
        },
      },
    ],
  };
}
