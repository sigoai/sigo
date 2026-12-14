import { z } from "zod";

// Device-local persistence for Workspace Document tree expanded node IDs (ADR-0069, SIGO-793).
// Stored in browser `localStorage` under `sigo:document-tree-expanded:v1:<serviceOrigin>:<workspaceId>`;
// erased on sign-out, account switch, or Workspace removal/revocation via `webAccess`.

export const DOCUMENT_TREE_EXPANDED_STORAGE_PREFIX = "sigo:document-tree-expanded:v1:";

const expandedIdListSchema = z.array(z.string().min(1)).max(4_096);

export function documentTreeExpandedKey(serviceOrigin: string, workspaceId: string): string {
  return `${DOCUMENT_TREE_EXPANDED_STORAGE_PREFIX}${encodeURIComponent(serviceOrigin)}:${encodeURIComponent(workspaceId)}`;
}

export function readExpandedDocumentIds(serviceOrigin: string, workspaceId: string): Set<string> {
  if (!serviceOrigin || !workspaceId) return new Set();
  try {
    const raw = localStorage.getItem(documentTreeExpandedKey(serviceOrigin, workspaceId));
    if (!raw) return new Set();
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = expandedIdListSchema.safeParse(parsedJson);
    return parsed.success ? new Set(parsed.data) : new Set();
  } catch {
    // Storage disabled or corrupt JSON: default to collapsed tree.
    return new Set();
  }
}

export function writeExpandedDocumentIds(
  serviceOrigin: string,
  workspaceId: string,
  expandedIds: ReadonlySet<string>,
): void {
  if (!serviceOrigin || !workspaceId) return;
  try {
    const key = documentTreeExpandedKey(serviceOrigin, workspaceId);
    if (expandedIds.size === 0) {
      localStorage.removeItem(key);
      return;
    }
    localStorage.setItem(key, JSON.stringify([...expandedIds]));
  } catch {
    // Quota exceeded or storage disabled: in-memory expansion still works for this session.
  }
}

export function clearExpandedDocumentIds(serviceOrigin: string, workspaceId: string): void {
  if (!serviceOrigin || !workspaceId) return;
  try {
    localStorage.removeItem(documentTreeExpandedKey(serviceOrigin, workspaceId));
  } catch {
    // Storage unavailable: nothing persisted to erase.
  }
}

export function clearAllExpandedDocumentIds(serviceOrigin: string): void {
  if (!serviceOrigin) return;
  const prefix = `${DOCUMENT_TREE_EXPANDED_STORAGE_PREFIX}${encodeURIComponent(serviceOrigin)}:`;
  try {
    const keysToRemove: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) keysToRemove.push(key);
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // Storage unavailable: nothing persisted to erase.
  }
}
