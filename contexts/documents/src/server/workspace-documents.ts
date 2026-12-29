import { announceSubjectTitle, followSubject } from "@sigo/comments/server";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  readActiveProject,
  WorkspaceStoreError,
  type WorkspaceContentModule,
} from "@sigo/workspaces/server";
import { z } from "zod";

import { LIST_DOCUMENT_BACKLINKS_QUERY } from "../document-backlinks.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  DELETE_DOCUMENT_MUTATION,
  DOCUMENT_TREE_CHECKSUM_QUERY,
  DOCUMENTS_COLLECTION,
  GET_DOCUMENT_QUERY,
  LIST_DOCUMENTS_QUERY,
  LIST_TRASH_DOCUMENTS_QUERY,
  MOVE_DOCUMENT_MUTATION,
  RESTORE_DOCUMENT_MUTATION,
  SET_DOCUMENT_ICON_MUTATION,
  SET_DOCUMENT_PROJECT_MUTATION,
  createDocumentInputSchema,
  createWorkspaceDocumentListItem,
  setDocumentProjectInputSchema,
  workspaceDocumentListItemSchema,
  workspaceDocumentSchema,
  type WorkspaceDocument,
  type WorkspaceDocumentListItem,
} from "../document-contract.ts";
import { documentShortIdFromId } from "../document-ids.ts";
import { SEARCH_DOCUMENTS_QUERY } from "../document-search.ts";
import { DOCUMENTS_SYNC_CONTRACT } from "../document-sync-contract.ts";
import { readDocumentCommentAnchors } from "./document-comments.ts";
import { handleSearchDocumentsQuery, upsertDocumentSearchIndex } from "./document-search-index.ts";
import {
  handleListDocumentBacklinksQuery,
  isBacklinkSourceType,
  purgeDocumentBacklinksForEntity,
  replaceDocumentBacklinksForSource,
} from "./workspace-document-backlinks.ts";
import {
  documentListColumns,
  documentReturningColumns,
  emitDocument,
  handleDeleteDocument,
  handleRestoreDocument,
  listTrashDocuments,
  nextSiblingSortKey,
  purgeExpiredDocuments,
  readDocumentMeta,
  recordDocumentEvent,
} from "./workspace-document-lifecycle.ts";
import { DOCUMENTS_MIGRATIONS } from "./workspace-documents-migrations.ts";
import {
  handleMoveDocument,
  handleSetDocumentIcon,
  readDocumentTreeChecksum,
} from "./workspace-documents-tree.ts";

const documentWithContentColumns = `${documentListColumns},
  COALESCE(c.markdown, '') AS markdown,
  COALESCE(c.plain_text, '') AS plainText,
  COALESCE(c.block_count, 0) AS blockCount,
  COALESCE(c.word_count, 0) AS wordCount,
  COALESCE(c.revision_number, 0) AS revisionNumber`;

const bodyStateRowSchema = z.object({ title: z.string(), deletedAt: z.number().int().nullable() });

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

// Documents also run independently of the discussion module.
function hasDiscussions(tx: SqliteExecutor): boolean {
  return !!tx.get("SELECT 1 FROM sqlite_master WHERE name='comment_followers'");
}

function assertActiveProject(tx: SqliteExecutor, projectId: string): void {
  if (!readActiveProject(tx, projectId)) {
    throw new WorkspaceStoreError("NOT_FOUND", "No active Project matches that ID.");
  }
}

export function createWorkspaceDocumentsModule(): WorkspaceContentModule {
  return {
    name: "documents",
    syncContract: DOCUMENTS_SYNC_CONTRACT,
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
        upsertDocumentSearchIndex(ctx.tx, {
          documentId: document.id,
          title: document.title,
          plainText: "",
        });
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
        if (hasDiscussions(ctx.tx))
          followSubject(ctx, { kind: "document", id }, ctx.actorAccountId);
        return { document };
      },
      [MOVE_DOCUMENT_MUTATION]: (ctx, payload) => handleMoveDocument(ctx, payload),
      [SET_DOCUMENT_ICON_MUTATION]: (ctx, payload) => handleSetDocumentIcon(ctx, payload),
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
      [DELETE_DOCUMENT_MUTATION]: handleDeleteDocument,
      [RESTORE_DOCUMENT_MUTATION]: handleRestoreDocument,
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
      [GET_DOCUMENT_QUERY]: ({ store }, input) => {
        const parsed = z.uuid().safeParse(input);
        if (!parsed.success) {
          throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Document ID.");
        }
        return readDocumentWithContent(store, parsed.data);
      },
      [LIST_TRASH_DOCUMENTS_QUERY]: listTrashDocuments,
      [DOCUMENT_TREE_CHECKSUM_QUERY]: ({ store }) => readDocumentTreeChecksum(store),
      [SEARCH_DOCUMENTS_QUERY]: handleSearchDocumentsQuery,
      [LIST_DOCUMENT_BACKLINKS_QUERY]: handleListDocumentBacklinksQuery,
    },
    onAlarm: purgeExpiredDocuments,
    hooks: {
      onEntityPurged: async (ctx, event) => {
        if (!isBacklinkSourceType(event.entityType)) return;
        await ctx.runSystemTransaction((txCtx) => {
          purgeDocumentBacklinksForEntity(txCtx.tx, event.entityType, event.entityId);
        });
      },
    },
    onBodySettled: (txCtx, input) => {
      if (!isBacklinkSourceType(input.entityType)) return;
      replaceDocumentBacklinksForSource(txCtx.tx, {
        sourceType: input.entityType,
        sourceId: input.entityId,
        markdown: input.markdown,
        mentions: input.mentions,
        now: txCtx.now,
      });
    },
    readDeferredSnapshot: (tx) => [readDocumentCommentAnchors(tx)],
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
          if (!current || current.deletedAt !== null) return;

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
          upsertDocumentSearchIndex(ctx.tx, {
            documentId: input.entityId,
            title: nextTitle,
            plainText,
          });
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
          if (nextTitle !== current.title && hasDiscussions(ctx.tx))
            announceSubjectTitle(ctx, { kind: "document", id: document.id });
        },
      },
    ],
  };
}
