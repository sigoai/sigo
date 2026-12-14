import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";

// Pure Document tree projection and breadcrumb helpers (ADR-0069, Decision 0077).

export interface DocumentTreeNode {
  readonly document: WorkspaceDocumentListItem;
  /** 1-based depth matching ARIA `aria-level` (unlimited nesting). */
  readonly level: number;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
}

export function displayDocumentTitle(title: string): string {
  const trimmed = title.trim();
  return trimmed.length > 0 ? trimmed : "Untitled";
}

function compareSiblingDocuments(
  a: WorkspaceDocumentListItem,
  b: WorkspaceDocumentListItem,
): number {
  if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Filters out soft-deleted Documents and returns active rows only. */
export function activeDocuments(
  documents: readonly WorkspaceDocumentListItem[],
): WorkspaceDocumentListItem[] {
  return documents.filter((document) => document.deletedAt === null);
}

/**
 * Builds the flattened visible tree rows in sibling `sortKey` order, expanding only nodes whose IDs
 * appear in `expandedIds`. Orphans whose parent is missing or soft-deleted render at the top level.
 */
export function buildDocumentTree(
  documents: readonly WorkspaceDocumentListItem[],
  expandedIds: ReadonlySet<string>,
): DocumentTreeNode[] {
  const active = activeDocuments(documents);
  const byId = new Map(active.map((doc) => [doc.id, doc]));
  const childrenByParent = new Map<string | null, WorkspaceDocumentListItem[]>();

  for (const doc of active) {
    const parentKey = doc.parentId !== null && byId.has(doc.parentId) ? doc.parentId : null;
    const list = childrenByParent.get(parentKey);
    if (list) list.push(doc);
    else childrenByParent.set(parentKey, [doc]);
  }
  for (const list of childrenByParent.values()) {
    list.sort(compareSiblingDocuments);
  }

  const result: DocumentTreeNode[] = [];
  const visited = new Set<string>();

  function visit(parentId: string | null, level: number): void {
    const siblings = childrenByParent.get(parentId);
    if (!siblings) return;
    for (const doc of siblings) {
      if (visited.has(doc.id)) continue;
      visited.add(doc.id);
      const children = childrenByParent.get(doc.id);
      const hasChildren = Boolean(children && children.length > 0);
      const expanded = hasChildren && expandedIds.has(doc.id);
      result.push({ document: doc, level, hasChildren, expanded });
      if (expanded) {
        visit(doc.id, level + 1);
      }
    }
  }

  visit(null, 1);
  return result;
}

/** Returns ancestor Document IDs from root down to immediate parent (excluding `documentId`). */
export function documentAncestorIds(
  documents: readonly WorkspaceDocumentListItem[],
  documentId: string,
  options?: { readonly includeDeleted?: boolean },
): string[] {
  const pool = options?.includeDeleted ? documents : activeDocuments(documents);
  const byId = new Map(pool.map((doc) => [doc.id, doc]));
  const ancestors: string[] = [];
  const visited = new Set<string>([documentId]);
  let current = byId.get(documentId);
  while (current?.parentId) {
    if (visited.has(current.parentId)) break;
    const parent = byId.get(current.parentId);
    if (!parent) break;
    visited.add(parent.id);
    ancestors.unshift(parent.id);
    current = parent;
  }
  return ancestors;
}

/** Returns the breadcrumb trail from root Document down to `documentId`. */
export function documentBreadcrumb(
  documents: readonly WorkspaceDocumentListItem[],
  documentId: string,
  options?: { readonly includeDeleted?: boolean },
): WorkspaceDocumentListItem[] {
  const pool = options?.includeDeleted ? documents : activeDocuments(documents);
  const byId = new Map(pool.map((doc) => [doc.id, doc]));
  const current = byId.get(documentId);
  if (!current) return [];
  const trail = documentAncestorIds(pool, documentId, options)
    .map((id) => byId.get(id))
    .filter((doc): doc is WorkspaceDocumentListItem => doc !== undefined);
  trail.push(current);
  return trail;
}
