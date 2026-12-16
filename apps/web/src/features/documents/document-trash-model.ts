import {
  canRestoreDocument,
  documentDaysRemaining,
  documentRestoreDeadline,
  type TrashDocumentItem,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import type { WorkspaceMember, WorkspaceRole } from "@sigo/workspaces/contract";

import { displayDocumentTitle } from "./document-tree-model.ts";

// Pure Trash view projection, relative-time formatting, and toast copy helpers (Decision 0077, ADR-0069).

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export function buildDocumentTrashItems(
  documents: readonly WorkspaceDocumentListItem[],
  options: {
    readonly currentAccountId: string | null;
    readonly role: WorkspaceRole;
    readonly now: number;
  },
): TrashDocumentItem[] {
  const { currentAccountId, role, now } = options;
  const nestedCountByRoot = new Map<string, number>();
  const roots: WorkspaceDocumentListItem[] = [];

  for (const doc of documents) {
    if (doc.deletedAt === null) continue;
    if (now >= documentRestoreDeadline(doc.deletedAt)) continue;
    const isRoot = doc.deleteRootId === null || doc.deleteRootId === doc.id;
    if (isRoot) {
      roots.push(doc);
    } else if (doc.deleteRootId !== null) {
      nestedCountByRoot.set(doc.deleteRootId, (nestedCountByRoot.get(doc.deleteRootId) ?? 0) + 1);
    }
  }

  roots.sort((a, b) => {
    const timeDiff = (b.deletedAt ?? 0) - (a.deletedAt ?? 0);
    if (timeDiff !== 0) return timeDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return roots.map((document) => {
    const deletedAt = document.deletedAt ?? now;
    return {
      document,
      nestedCount: nestedCountByRoot.get(document.id) ?? 0,
      deletedBy: document.deletedBy,
      deletedByName: document.deletedByName,
      deletedAt,
      daysRemaining: documentDaysRemaining(deletedAt, now),
      canRestore: canRestoreDocument({
        document,
        accountId: currentAccountId,
        role,
        now,
      }),
    };
  });
}

export function formatTrashRelativeTime(deletedAt: number, now: number): string {
  const elapsed = Math.max(0, now - deletedAt);
  if (elapsed < MINUTE_MS) return "just now";
  if (elapsed < HOUR_MS) return `${String(Math.floor(elapsed / MINUTE_MS))}m ago`;
  if (elapsed < DAY_MS) return `${String(Math.floor(elapsed / HOUR_MS))}h ago`;
  const days = Math.floor(elapsed / DAY_MS);
  return days === 1 ? "1 day ago" : `${String(days)} days ago`;
}

export function resolveDeleterName(
  deletedBy: string | null,
  deletedByName: string | null,
  members: readonly WorkspaceMember[],
): string | null {
  const stored = deletedByName?.trim();
  if (stored) return stored;
  if (deletedBy) {
    const member = members.find((entry) => entry.accountId === deletedBy);
    const memberName = member?.name?.trim();
    if (memberName) return memberName;
  }
  return null;
}

export function formatTrashMetaLine(input: {
  readonly nestedCount: number;
  readonly deletedBy: string | null;
  readonly deletedByName: string | null;
  readonly deletedAt: number;
  readonly daysRemaining: number;
  readonly currentAccountId: string | null;
  readonly members: readonly WorkspaceMember[];
  readonly now: number;
}): string {
  const isSelf = input.deletedBy !== null && input.deletedBy === input.currentAccountId;
  const deleter = isSelf
    ? "you"
    : (resolveDeleterName(input.deletedBy, input.deletedByName, input.members) ?? "a member");
  const relativeTime = formatTrashRelativeTime(input.deletedAt, input.now);
  const daysText =
    input.daysRemaining === 1 ? "1 day left" : `${String(input.daysRemaining)} days left`;

  if (input.nestedCount > 0) {
    const nestedLabel =
      input.nestedCount === 1
        ? "With 1 nested Document"
        : `With ${String(input.nestedCount)} nested Documents`;
    return `${nestedLabel} · deleted by ${deleter}, ${relativeTime} · ${daysText}`;
  }
  return `Deleted by ${deleter}, ${relativeTime} · ${daysText}`;
}

export function formatTrashWhoCanRestore(input: {
  readonly deletedBy: string | null;
  readonly deletedByName: string | null;
  readonly members: readonly WorkspaceMember[];
}): string {
  const name =
    resolveDeleterName(input.deletedBy, input.deletedByName, input.members) ?? "The deleter";
  return `${name} or the Owner can restore`;
}

export function formatDeleteUndoToastMessage(title: string, nestedCount: number): string {
  const label = displayDocumentTitle(title);
  if (nestedCount <= 0) return `Deleted "${label}"`;
  if (nestedCount === 1) return `Deleted "${label}" (and 1 nested Document)`;
  return `Deleted "${label}" (and ${String(nestedCount)} nested Documents)`;
}

export function formatRestoreTopLevelNotice(
  title: string,
  formerParentTitle: string | null,
): string {
  const label = displayDocumentTitle(title);
  if (formerParentTitle && formerParentTitle.trim().length > 0) {
    return `${label} is back at the top level. Its former parent, ${formerParentTitle.trim()}, was deleted.`;
  }
  return `${label} is back at the top level. Its former parent was deleted.`;
}
