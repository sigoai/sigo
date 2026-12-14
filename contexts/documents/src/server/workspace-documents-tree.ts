import type { SqliteExecutor } from "@sigo/sqlite-store";
import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  moveDocumentInputSchema,
  setDocumentIconInputSchema,
  type WorkspaceDocumentListItem,
} from "../document-contract.ts";
import { computeDocumentTreeChecksum } from "../document-tree.ts";
import { emitDocument, readDocumentMeta, recordDocumentEvent } from "./workspace-document-rows.ts";

// Server-side Document tree move, cycle detection, icon setting, and checksum helpers (ADR-0069).

const parentLookupSchema = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
});

const treeChecksumRowSchema = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  sortKey: z.string(),
  deletedAt: z.number().int().nullable(),
});

/** Computes the authoritative active Document tree checksum inside `WorkspaceStore`. */
export function readDocumentTreeChecksum(store: SqliteExecutor): string {
  const rows = store
    .all(
      `SELECT id, parent_id AS parentId, sort_key AS sortKey, deleted_at AS deletedAt
       FROM documents
       WHERE deleted_at IS NULL
       ORDER BY id`,
    )
    .map((raw) => treeChecksumRowSchema.parse(raw));
  return computeDocumentTreeChecksum(rows);
}

/**
 * Verifies that `targetParentId` exists (and is active) and does not lie within `documentId`'s
 * own subtree, rejecting self/descendant cycles inside the move transaction.
 */
function assertAcyclicTargetParent(
  tx: SqliteExecutor,
  documentId: string,
  targetParentId: string,
): void {
  if (targetParentId === documentId) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      "Cannot move a Document inside itself or one of its nested Documents.",
      { reason: "cycle", documentId, parentId: targetParentId },
    );
  }

  let cursor: string | null = targetParentId;
  let checkedTarget = false;
  const visited = new Set<string>();
  while (cursor !== null) {
    if (visited.has(cursor)) {
      throw new WorkspaceStoreError(
        "CONFLICT",
        "Cannot move a Document inside itself or one of its nested Documents.",
        { reason: "cycle", documentId, parentId: targetParentId },
      );
    }
    visited.add(cursor);
    const raw = tx.get(
      "SELECT id, parent_id AS parentId FROM documents WHERE id = ? AND deleted_at IS NULL",
      cursor,
    );
    if (!raw) {
      if (!checkedTarget) {
        throw new WorkspaceStoreError("NOT_FOUND", "Target parent Document not found.");
      }
      return;
    }
    checkedTarget = true;
    const row = parentLookupSchema.parse(raw);
    if (row.parentId === documentId) {
      throw new WorkspaceStoreError(
        "CONFLICT",
        "Cannot move a Document inside itself or one of its nested Documents.",
        { reason: "cycle", documentId, parentId: targetParentId },
      );
    }
    cursor = row.parentId;
  }
}

export function handleMoveDocument(
  ctx: WorkspaceMutationContext,
  payload: unknown,
): { document: WorkspaceDocumentListItem; treeChecksum: string } {
  const parsed = moveDocumentInputSchema.safeParse(payload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Document move.");
  }
  const { id, parentId, sortKey } = parsed.data;
  const current = readDocumentMeta(ctx.tx, id);
  if (!current || current.deletedAt !== null) {
    throw new WorkspaceStoreError("NOT_FOUND", "Document not found.");
  }
  if (parentId !== null) {
    assertAcyclicTargetParent(ctx.tx, id, parentId);
  }

  if (current.parentId === parentId && current.sortKey === sortKey) {
    return { document: current, treeChecksum: readDocumentTreeChecksum(ctx.tx) };
  }

  // Only root Documents store `project_id`; nesting clears it so the subtree inherits its new root's Project.
  const nextProjectId = parentId === null ? current.projectId : null;
  const document: WorkspaceDocumentListItem = {
    ...current,
    parentId,
    sortKey,
    projectId: nextProjectId,
    updatedAt: ctx.now,
  };
  ctx.tx.run(
    `UPDATE documents
     SET parent_id = ?, sort_key = ?, project_id = ?, updated_at = ?
     WHERE id = ?`,
    document.parentId,
    document.sortKey,
    document.projectId,
    document.updatedAt,
    document.id,
  );
  recordDocumentEvent(ctx.tx, {
    documentId: document.id,
    kind: "moved",
    actorType: "member",
    actorId: ctx.actorAccountId,
    payload: {
      previousParentId: current.parentId,
      parentId: document.parentId,
      previousSortKey: current.sortKey,
      sortKey: document.sortKey,
      previousProjectId: current.projectId,
      projectId: document.projectId,
    },
    now: ctx.now,
  });
  emitDocument(ctx, document);
  return { document, treeChecksum: readDocumentTreeChecksum(ctx.tx) };
}

export function handleSetDocumentIcon(
  ctx: WorkspaceMutationContext,
  payload: unknown,
): { document: WorkspaceDocumentListItem } {
  const parsed = setDocumentIconInputSchema.safeParse(payload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Document icon.");
  }
  const { id, icon } = parsed.data;
  const current = readDocumentMeta(ctx.tx, id);
  if (!current || current.deletedAt !== null) {
    throw new WorkspaceStoreError("NOT_FOUND", "Document not found.");
  }
  if (current.icon === icon) return { document: current };

  const document: WorkspaceDocumentListItem = {
    ...current,
    icon,
    updatedAt: ctx.now,
  };
  ctx.tx.run("UPDATE documents SET icon = ?, updated_at = ? WHERE id = ?", icon, ctx.now, id);
  recordDocumentEvent(ctx.tx, {
    documentId: id,
    kind: "icon_changed",
    actorType: "member",
    actorId: ctx.actorAccountId,
    payload: { previousIcon: current.icon, icon },
    now: ctx.now,
  });
  emitDocument(ctx, document);
  return { document };
}
