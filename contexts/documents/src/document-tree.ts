import { z } from "zod";

import type { WorkspaceDocumentListItem } from "./document-contract.ts";
import { documentIdSchema } from "./document-ids.ts";

// Pure Document tree invariants: deterministic tree checksum (drift detection),
// root Project inheritance resolution, subtree membership, and cycle conflict parsing (ADR-0069).

export interface DocumentMoveCycleConflict {
  readonly reason: "cycle";
  readonly documentId: string;
  readonly parentId: string;
}

export const documentMoveCycleConflictSchema: z.ZodType<DocumentMoveCycleConflict> = z.object({
  reason: z.literal("cycle"),
  documentId: documentIdSchema,
  parentId: documentIdSchema,
});

/** Extracts structured cycle-conflict metadata from a rejected `documents.move` error payload. */
export function parseDocumentMoveCycleConflict(data: unknown): DocumentMoveCycleConflict | null {
  const parsed = documentMoveCycleConflictSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/**
 * Resolves a Document's effective Project ID by walking up to its root Document (ADR-0064, ADR-0069).
 * Only roots store `projectId`; all descendants inherit their root's `projectId`.
 */
export function resolveDocumentProjectId(
  documents: readonly Pick<
    WorkspaceDocumentListItem,
    "id" | "parentId" | "projectId" | "deletedAt"
  >[],
  documentId: string,
): string | null {
  const byId = new Map<
    string,
    Pick<WorkspaceDocumentListItem, "id" | "parentId" | "projectId" | "deletedAt">
  >();
  for (const doc of documents) {
    if (doc.deletedAt === null) byId.set(doc.id, doc);
  }
  let current = byId.get(documentId);
  if (!current) return null;
  const visited = new Set<string>([current.id]);
  while (current.parentId !== null) {
    if (visited.has(current.parentId)) return null;
    const parent = byId.get(current.parentId);
    if (!parent) return null;
    visited.add(parent.id);
    current = parent;
  }
  return current.projectId;
}

/**
 * Returns the set of active Document IDs consisting of `rootId` and all of its descendants.
 * Used to disable invalid move/drop targets that would introduce a cycle.
 */
export function documentSubtreeIds(
  documents: readonly Pick<WorkspaceDocumentListItem, "id" | "parentId" | "deletedAt">[],
  rootId: string,
): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const doc of documents) {
    if (doc.deletedAt !== null || doc.parentId === null) continue;
    const siblings = childrenByParent.get(doc.parentId);
    if (siblings) siblings.push(doc.id);
    else childrenByParent.set(doc.parentId, [doc.id]);
  }
  const subtree = new Set<string>([rootId]);
  const stack: string[] = [rootId];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const children = childrenByParent.get(current);
    if (!children) continue;
    for (const childId of children) {
      if (subtree.has(childId)) continue;
      subtree.add(childId);
      stack.push(childId);
    }
  }
  return subtree;
}

const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const FNV_MASK_64 = 0xffffffffffffffffn;

/**
 * Computes a deterministic 64-bit hex checksum over the active Document tree's topology
 * (`id`, `parentId`, `sortKey`) so clients and server can detect tree drift (ADR-0069).
 */
export function computeDocumentTreeChecksum(
  documents: readonly Pick<
    WorkspaceDocumentListItem,
    "id" | "parentId" | "sortKey" | "deletedAt"
  >[],
): string {
  const active = documents
    .filter((doc) => doc.deletedAt === null)
    .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let hash = FNV_OFFSET_BASIS_64;
  for (const doc of active) {
    const line = `${doc.id}|${doc.parentId ?? ""}|${doc.sortKey}\n`;
    for (let i = 0; i < line.length; i += 1) {
      hash ^= BigInt(line.charCodeAt(i));
      hash = (hash * FNV_PRIME_64) & FNV_MASK_64;
    }
  }
  return hash.toString(16).padStart(16, "0");
}
