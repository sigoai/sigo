import { DOCUMENT_COMMENT_ANCHORS_COLLECTION } from "@sigo/comments/contract";
import { purgeDiscussion, setUpdatesHidden } from "@sigo/comments/server";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  WorkspaceStoreError,
  type WorkspaceHookContext,
  type WorkspaceMutationContext,
  type WorkspaceQueryContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

import {
  DOCUMENTS_COLLECTION,
  DOCUMENT_RESTORE_WINDOW_MS,
  canRestoreDocument,
  deleteDocumentInputSchema,
  documentDaysRemaining,
  documentRestoreDeadline,
  restoreDocumentInputSchema,
  workspaceDocumentListItemSchema,
  type DeleteDocumentResult,
  type RestoreDocumentResult,
  type TrashDocumentItem,
  type WorkspaceDocumentListItem,
} from "../document-contract.ts";
import { hasDiscussions } from "./document-comments.ts";
import {
  documentListColumns,
  documentReturningColumns,
  emitDocument,
  nextSiblingSortKey,
  readDocumentMeta,
  recordDocumentEvent,
} from "./workspace-document-rows.ts";

// Soft delete, Trash listing, Restore (subtree-scoped via `delete_root_id` with former-parent fallback),
// and 30-day `ws_alarms` purge for Workspace Documents (ADR-0069, SIGO-794).

export {
  documentListColumns,
  documentReturningColumns,
  emitDocument,
  nextSiblingSortKey,
  readDocumentMeta,
  recordDocumentEvent,
} from "./workspace-document-rows.ts";

const idRowSchema = z.object({ id: z.string() });
const nestedCountRowSchema = z.object({
  rootId: z.string(),
  nestedCount: z.number().int().nonnegative(),
});
const expiredDocumentRowSchema = z.object({
  id: z.string(),
  deleteRootId: z.string().nullable(),
});
const tableNameRowSchema = z.object({ name: z.string() });
const eventPayloadRowSchema = z.object({ payloadJson: z.string() });
const deletedEventPayloadSchema = z.object({
  formerParentTitle: z.string().nullable().optional(),
});

export function documentPurgeAlarmOwner(rootId: string): string {
  return `documents:purge:${rootId}`;
}

function readRecordedFormerParentTitle(tx: SqliteExecutor, documentId: string): string | null {
  const raw = tx.get(
    `SELECT payload_json AS payloadJson
     FROM document_events
     WHERE document_id = ? AND kind = 'deleted'
     ORDER BY created_at DESC, rowid DESC
     LIMIT 1`,
    documentId,
  );
  if (!raw) return null;
  try {
    const parsedJson = JSON.parse(eventPayloadRowSchema.parse(raw).payloadJson) as unknown;
    const payload = deletedEventPayloadSchema.safeParse(parsedJson);
    const title = payload.success ? payload.data.formerParentTitle?.trim() : undefined;
    return title && title.length > 0 ? title : null;
  } catch {
    return null;
  }
}

export function handleDeleteDocument(
  ctx: WorkspaceMutationContext,
  payload: unknown,
): DeleteDocumentResult {
  const parsed = deleteDocumentInputSchema.safeParse(payload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Document ID.");
  }
  const target = readDocumentMeta(ctx.tx, parsed.data.id);
  if (!target) {
    throw new WorkspaceStoreError("NOT_FOUND", "Document not found.");
  }
  if (target.deletedAt !== null) {
    throw new WorkspaceStoreError("CONFLICT", "Document is already deleted.");
  }

  const formerParent = target.parentId !== null ? readDocumentMeta(ctx.tx, target.parentId) : null;
  const formerParentTitle = formerParent !== null ? formerParent.title.trim() || "Untitled" : null;

  const subtreeRows = ctx.tx.all(
    `WITH RECURSIVE subtree(id) AS (
       SELECT id FROM documents WHERE id = ? AND deleted_at IS NULL
       UNION ALL
       SELECT d.id FROM documents d
       INNER JOIN subtree s ON d.parent_id = s.id
       WHERE d.deleted_at IS NULL
     )
     SELECT id FROM subtree`,
    target.id,
  );
  const targetIds = subtreeRows.map((row) => idRowSchema.parse(row).id);
  const placeholders = targetIds.map(() => "?").join(", ");
  const updatedRows = ctx.tx
    .all(
      `UPDATE documents
       SET deleted_at = ?, deleted_by = ?, deleted_by_name = ?, delete_root_id = ?, updated_at = ?
       WHERE id IN (${placeholders}) AND deleted_at IS NULL
       RETURNING ${documentReturningColumns}`,
      ctx.now,
      ctx.actorAccountId,
      ctx.actorName,
      target.id,
      ctx.now,
      ...targetIds,
    )
    .map((row) => workspaceDocumentListItemSchema.parse(row));

  const discussions = hasDiscussions(ctx.tx);
  let updatedRoot: WorkspaceDocumentListItem | undefined;
  const deletedIds: string[] = [];
  for (const row of updatedRows) {
    if (row.id === target.id) updatedRoot = row;
    deletedIds.push(row.id);
    if (discussions) setUpdatesHidden(ctx, { kind: "document", id: row.id }, true);
    emitDocument(ctx, row);
    ctx.emitLifecycleEvent({
      kind: "entity_deleted",
      workspaceId: ctx.workspaceId,
      entityType: "document",
      entityId: row.id,
      actorAccountId: ctx.actorAccountId,
      now: ctx.now,
    });
  }
  if (!updatedRoot) {
    throw new WorkspaceStoreError("CONFLICT", "Document is already deleted.");
  }

  const nestedCount = Math.max(0, deletedIds.length - 1);
  recordDocumentEvent(ctx.tx, {
    documentId: target.id,
    kind: "deleted",
    actorType: "member",
    actorId: ctx.actorAccountId,
    payload: {
      deleteRootId: target.id,
      deletedIds,
      nestedCount,
      formerParentId: target.parentId,
      formerParentTitle,
    },
    now: ctx.now,
  });
  ctx.scheduleAlarm(documentPurgeAlarmOwner(target.id), documentRestoreDeadline(ctx.now));

  return {
    document: updatedRoot,
    deletedIds,
    nestedCount,
  };
}

export function handleRestoreDocument(
  ctx: WorkspaceMutationContext,
  payload: unknown,
): RestoreDocumentResult {
  const parsed = restoreDocumentInputSchema.safeParse(payload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Document ID.");
  }
  const target = readDocumentMeta(ctx.tx, parsed.data.id);
  if (!target) {
    throw new WorkspaceStoreError("NOT_FOUND", "Document not found.");
  }
  if (target.deletedAt === null) {
    throw new WorkspaceStoreError("CONFLICT", "Document is not deleted.");
  }
  if (target.deleteRootId !== null && target.deleteRootId !== target.id) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      "Restore the top-level Deleted Document that removed this Document.",
    );
  }
  if (ctx.now >= documentRestoreDeadline(target.deletedAt)) {
    throw new WorkspaceStoreError("CONFLICT", "Document restore window has expired.");
  }
  if (
    !canRestoreDocument({
      document: target,
      accountId: ctx.actorAccountId,
      role: ctx.actorRole,
      now: ctx.now,
    })
  ) {
    throw new WorkspaceStoreError(
      "FORBIDDEN",
      "Only the person who deleted this Document or the Workspace Owner can restore it.",
    );
  }

  let movedToTopLevel = false;
  let formerParentTitle: string | null = null;
  let nextParentId = target.parentId;
  let nextSortKey = target.sortKey;

  if (target.parentId !== null) {
    const formerParent = readDocumentMeta(ctx.tx, target.parentId);
    if (!formerParent || formerParent.deletedAt !== null) {
      movedToTopLevel = true;
      formerParentTitle =
        formerParent !== null
          ? formerParent.title.trim() || "Untitled"
          : readRecordedFormerParentTitle(ctx.tx, target.id);
      nextParentId = null;
      nextSortKey = nextSiblingSortKey(ctx.tx, null);
    }
  }

  const restoredRows = ctx.tx
    .all(
      `UPDATE documents
       SET
         parent_id = CASE WHEN id = ? THEN ? ELSE parent_id END,
         sort_key = CASE WHEN id = ? THEN ? ELSE sort_key END,
         deleted_at = NULL,
         deleted_by = NULL,
         deleted_by_name = NULL,
         delete_root_id = NULL,
         updated_at = ?
       WHERE (delete_root_id = ? OR (delete_root_id IS NULL AND id = ?))
         AND deleted_at IS NOT NULL
       RETURNING ${documentReturningColumns}`,
      target.id,
      nextParentId,
      target.id,
      nextSortKey,
      ctx.now,
      target.id,
      target.id,
    )
    .map((row) => workspaceDocumentListItemSchema.parse(row));

  const discussions = hasDiscussions(ctx.tx);
  let restoredRoot: WorkspaceDocumentListItem | undefined;
  const restoredIds: string[] = [];
  for (const row of restoredRows) {
    if (row.id === target.id) restoredRoot = row;
    restoredIds.push(row.id);
    if (discussions) setUpdatesHidden(ctx, { kind: "document", id: row.id }, false);
    emitDocument(ctx, row);
    ctx.emitLifecycleEvent({
      kind: "entity_restored",
      workspaceId: ctx.workspaceId,
      entityType: "document",
      entityId: row.id,
      actorAccountId: ctx.actorAccountId,
      now: ctx.now,
    });
  }
  if (!restoredRoot) {
    throw new WorkspaceStoreError("CONFLICT", "Document is not deleted.");
  }

  ctx.cancelAlarm(documentPurgeAlarmOwner(target.id));
  const nestedCount = Math.max(0, restoredIds.length - 1);
  recordDocumentEvent(ctx.tx, {
    documentId: target.id,
    kind: "restored",
    actorType: "member",
    actorId: ctx.actorAccountId,
    payload: {
      restoredIds,
      nestedCount,
      movedToTopLevel,
      formerParentTitle,
    },
    now: ctx.now,
  });

  return {
    document: restoredRoot,
    restoredIds,
    nestedCount,
    movedToTopLevel,
    formerParentTitle,
  };
}

export function listTrashDocuments(ctx: WorkspaceQueryContext): TrashDocumentItem[] {
  const cutoff = ctx.now - DOCUMENT_RESTORE_WINDOW_MS;
  const roots = ctx.store
    .all(
      `SELECT ${documentListColumns}
       FROM documents d
       WHERE d.deleted_at IS NOT NULL
         AND d.deleted_at > ?
         AND (d.delete_root_id = d.id OR d.delete_root_id IS NULL)
       ORDER BY d.deleted_at DESC, d.id ASC`,
      cutoff,
    )
    .map((raw) => workspaceDocumentListItemSchema.parse(raw));

  if (roots.length === 0) return [];

  const countRows = ctx.store.all(
    `SELECT delete_root_id AS rootId, MAX(COUNT(*) - 1, 0) AS nestedCount
     FROM documents
     WHERE deleted_at IS NOT NULL AND delete_root_id IS NOT NULL
     GROUP BY delete_root_id`,
  );
  const nestedCountByRoot = new Map<string, number>();
  for (const raw of countRows) {
    const row = nestedCountRowSchema.parse(raw);
    nestedCountByRoot.set(row.rootId, row.nestedCount);
  }

  return roots.map((document) => {
    const deletedAt = document.deletedAt ?? ctx.now;
    return {
      document,
      nestedCount: nestedCountByRoot.get(document.id) ?? 0,
      deletedBy: document.deletedBy,
      deletedByName: document.deletedByName,
      deletedAt,
      daysRemaining: documentDaysRemaining(deletedAt, ctx.now),
      canRestore: canRestoreDocument({
        document,
        accountId: ctx.actorAccountId,
        role: ctx.actorRole,
        now: ctx.now,
      }),
    };
  });
}

export async function purgeExpiredDocuments(ctx: WorkspaceHookContext): Promise<void> {
  await ctx.runSystemTransaction((system) => {
    const expiredRows = system.tx
      .all(
        `SELECT id, delete_root_id AS deleteRootId
         FROM documents
         WHERE deleted_at IS NOT NULL AND deleted_at <= ?`,
        system.now - DOCUMENT_RESTORE_WINDOW_MS,
      )
      .map((raw) => expiredDocumentRowSchema.parse(raw));

    if (expiredRows.length === 0) return;

    const optionalTables = new Set(
      system.tx
        .all(
          `SELECT name FROM sqlite_master
           WHERE type = 'table' AND name IN ('document_search', 'document_backlinks')`,
        )
        .map((raw) => tableNameRowSchema.parse(raw).name),
    );
    const hasSearchTable = optionalTables.has("document_search");
    const hasBacklinksTable = optionalTables.has("document_backlinks");

    const discussions = hasDiscussions(system.tx);
    for (const row of expiredRows) {
      if (discussions) purgeDiscussion(system, { kind: "document", id: row.id });
      for (const raw of system.tx.all(
        "SELECT id FROM document_comment_anchors WHERE document_id=?",
        row.id,
      )) {
        const entityId = idRowSchema.parse(raw).id;
        const collection = DOCUMENT_COMMENT_ANCHORS_COLLECTION;
        system.redactEntityHistory({ collection, entityId, redactResult: (result) => result });
        system.emitChange({ collection, entityId, op: "delete", payload: null });
      }
      if (hasSearchTable) {
        system.tx.run("DELETE FROM document_search WHERE document_id = ?", row.id);
      }
      if (hasBacklinksTable) {
        system.tx.run(
          "DELETE FROM document_backlinks WHERE target_document_id = ? OR (source_type = 'document' AND source_id = ?)",
          row.id,
          row.id,
        );
      }
      system.tx.run("DELETE FROM document_contents WHERE document_id = ?", row.id);
      system.tx.run("DELETE FROM document_events WHERE document_id = ?", row.id);
      system.tx.run("DELETE FROM documents WHERE id = ?", row.id);
      system.emitChange({
        collection: DOCUMENTS_COLLECTION,
        op: "delete",
        entityId: row.id,
        payload: null,
      });
      if (row.deleteRootId === null || row.deleteRootId === row.id) {
        system.cancelAlarm(documentPurgeAlarmOwner(row.id));
      }
      system.emitLifecycleEvent({
        kind: "entity_purged",
        workspaceId: system.workspaceId,
        entityType: "document",
        entityId: row.id,
        actorAccountId: null,
        now: system.now,
      });
    }
  });
}
