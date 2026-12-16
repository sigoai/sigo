import {
  documentSubtreeIds,
  generateSortKeyBetween,
  generateTrailingSortKey,
  type MoveDocumentInput,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";

// Pure Document tree drag-and-drop drop-zone and sort-key calculation helpers (Decision 0077, ADR-0069).

export type DocumentDropPosition = "before" | "inside" | "after";

export interface DocumentDropTarget {
  readonly targetId: string;
  readonly position: DocumentDropPosition;
  readonly invalid: boolean;
}

const EDGE_DROP_RATIO = 0.25;

function compareSiblings(a: WorkspaceDocumentListItem, b: WorkspaceDocumentListItem): number {
  if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function activeSiblingsOf(
  documents: readonly WorkspaceDocumentListItem[],
  parentId: string | null,
  excludeId?: string,
): WorkspaceDocumentListItem[] {
  return documents
    .filter((doc) => doc.deletedAt === null && doc.parentId === parentId && doc.id !== excludeId)
    .toSorted(compareSiblings);
}

/**
 * Resolves the drop zone (`before` / `inside` / `after`) and cycle validity when dragging
 * `sourceId` over `targetId` at vertical ratio `ratio` in `[0, 1]`.
 */
export function computeDocumentDropTarget(
  documents: readonly WorkspaceDocumentListItem[],
  sourceId: string,
  targetId: string,
  ratio: number,
): DocumentDropTarget {
  const position: DocumentDropPosition =
    ratio < EDGE_DROP_RATIO ? "before" : ratio > 1 - EDGE_DROP_RATIO ? "after" : "inside";
  const target = documents.find((doc) => doc.deletedAt === null && doc.id === targetId);
  if (!target) {
    return { targetId, position, invalid: true };
  }
  const subtree = documentSubtreeIds(documents, sourceId);
  const invalid =
    subtree.has(targetId) ||
    (position !== "inside" && target.parentId !== null && subtree.has(target.parentId));
  return { targetId, position, invalid };
}

function sortKeyBetweenSiblings(
  before: WorkspaceDocumentListItem | undefined,
  after: WorkspaceDocumentListItem | undefined,
): string {
  const lo = before?.sortKey ?? null;
  const hi = after?.sortKey ?? null;
  if (lo && hi && !(lo < hi)) {
    // Guard against duplicate sortKey ties from concurrent unjittered writes.
    return generateTrailingSortKey(lo);
  }
  return generateSortKeyBetween(lo, hi);
}

/**
 * Computes the `documents.move` payload for dropping `sourceId` at `position` relative to `targetId`.
 * Returns `null` when the drop would create a cycle, target a missing row, or leave position unchanged.
 */
export function computeDocumentMovePayload(
  documents: readonly WorkspaceDocumentListItem[],
  sourceId: string,
  targetId: string,
  position: DocumentDropPosition,
): MoveDocumentInput | null {
  const source = documents.find((doc) => doc.deletedAt === null && doc.id === sourceId);
  const target = documents.find((doc) => doc.deletedAt === null && doc.id === targetId);
  if (!source || !target) return null;

  const subtree = documentSubtreeIds(documents, sourceId);
  if (subtree.has(targetId)) return null;
  if (position !== "inside" && target.parentId !== null && subtree.has(target.parentId)) {
    return null;
  }

  if (position === "inside") {
    const children = activeSiblingsOf(documents, target.id, sourceId);
    const lastChild = children.at(-1);
    return {
      id: sourceId,
      parentId: target.id,
      sortKey: generateTrailingSortKey(lastChild?.sortKey ?? null),
    };
  }

  const nextParentId = target.parentId;
  const siblings = activeSiblingsOf(documents, nextParentId, sourceId);
  const targetIndex = siblings.findIndex((doc) => doc.id === targetId);
  if (targetIndex < 0) return null;

  const before = position === "before" ? siblings[targetIndex - 1] : target;
  const after = position === "before" ? target : siblings[targetIndex + 1];
  const sortKey = sortKeyBetweenSiblings(before, after);

  if (
    source.parentId === nextParentId &&
    (!before || before.sortKey < source.sortKey) &&
    (!after || source.sortKey < after.sortKey)
  ) {
    return null;
  }
  return { id: sourceId, parentId: nextParentId, sortKey };
}

/** Computes a trailing `documents.move` payload placing `sourceId` at the end of `targetParentId`. */
export function computeMoveIntoParentPayload(
  documents: readonly WorkspaceDocumentListItem[],
  sourceId: string,
  targetParentId: string | null,
): MoveDocumentInput | null {
  const source = documents.find((doc) => doc.deletedAt === null && doc.id === sourceId);
  if (!source) return null;
  if (targetParentId !== null) {
    const target = documents.find((doc) => doc.deletedAt === null && doc.id === targetParentId);
    if (!target) return null;
    if (documentSubtreeIds(documents, sourceId).has(targetParentId)) return null;
  }
  const siblings = activeSiblingsOf(documents, targetParentId, sourceId);
  const lastSibling = siblings.at(-1);
  return {
    id: sourceId,
    parentId: targetParentId,
    sortKey: generateTrailingSortKey(lastSibling?.sortKey ?? null),
  };
}
