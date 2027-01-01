import { and, eq, isNull } from "drizzle-orm";

import {
  workspaceInboxWaitingFields,
  type MarkNotificationReadOutput,
  type WorkspaceInboxItem,
  type WorkspaceInboxOutput,
} from "../contract.ts";
import {
  listPendingAccessRequestsForInbox,
  listPendingInvitationsForInbox,
  listPendingTransfersForInbox,
  sortInboxItems,
} from "./inbox-items.ts";
import { listUnreadNotifications } from "./inbox-notifications.ts";
import type { AccountInboxDeps } from "./inbox-types.ts";
import { listWaiting } from "./mention-summary-store.ts";
import { accountNotifications } from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

export type { AccountInboxDeps } from "./inbox-types.ts";

// Account-level Workspace Inbox queries and informational notification persistence (ADR-0052, SIGO-586).
// Actionable items are derived live from source tables (`workspace_invitations`, `workspace_access_requests`,
// `workspace_ownership_transfers`) with no stored copies, so acting on any device resolves the item everywhere at once.
// Informational notifications live in `account_notifications` and clear when read.

/**
 * Lists account-level Workspace Inbox actionable items (`Needs you`) and unread informational notifications (`Done`).
 * Newest first within each list. Future tickets extend `items` with ownership transfers (SIGO-591) without
 * changing the endpoint shape.
 */
export async function listAccountWorkspaceInbox(
  db: WorkspacesDatabase,
  deps: AccountInboxDeps,
  accountId: string,
  now: number,
): Promise<WorkspaceInboxOutput> {
  const [caller] = await deps.memberProfiles([accountId]);
  const [invitations, accessRequests, transfers, notifications, waiting] = await Promise.all([
    listPendingInvitationsForInbox(db, deps, accountId, caller, now),
    listPendingAccessRequestsForInbox(db, deps.memberProfiles, accountId),
    listPendingTransfersForInbox(db, deps, accountId),
    listUnreadNotifications(db, deps.memberProfiles, accountId),
    listWaiting(db, deps, accountId),
  ]);

  const items: WorkspaceInboxItem[] = sortInboxItems([
    ...invitations,
    ...accessRequests,
    ...transfers,
  ]);
  const mentions = waiting.groups
    .flatMap(({ items }) => {
      const first = items.find(({ reason }) => reason === "mention");
      if (first?.reason !== "mention") return [];
      const { reason: _, ...mention } = first;
      return [mention];
    })
    .sort((a, b) => a.since - b.since);
  return {
    items,
    notifications,
    // A partial list cannot safely settle notifications on the phone.
    ...(waiting.complete && workspaceInboxWaitingFields(waiting.groups)),
    ...(mentions.length > 0 && { waitingMentions: mentions }),
  };
}

export type MarkNotificationReadResult =
  | { readonly ok: true; readonly output: MarkNotificationReadOutput }
  | { readonly ok: false; readonly reason: "not_found" };

/**
 * Marks one account notification as read. Idempotent when already read (returns the original `readAt`);
 * returns `not_found` for unknown IDs or notifications belonging to another Account.
 */
export async function markAccountNotificationRead(
  db: WorkspacesDatabase,
  accountId: string,
  notificationId: string,
  now: number,
): Promise<MarkNotificationReadResult> {
  const [existing] = await db
    .select({ id: accountNotifications.id, readAt: accountNotifications.readAt })
    .from(accountNotifications)
    .where(
      and(
        eq(accountNotifications.id, notificationId),
        eq(accountNotifications.accountId, accountId),
      ),
    );
  if (!existing) return { ok: false, reason: "not_found" };
  if (existing.readAt !== null) {
    return { ok: true, output: { id: existing.id, readAt: existing.readAt } };
  }

  const [updated] = await db
    .update(accountNotifications)
    .set({ readAt: now })
    .where(
      and(
        eq(accountNotifications.id, notificationId),
        eq(accountNotifications.accountId, accountId),
        isNull(accountNotifications.readAt),
      ),
    )
    .returning({ id: accountNotifications.id, readAt: accountNotifications.readAt });

  if (updated && updated.readAt !== null) {
    return { ok: true, output: { id: updated.id, readAt: updated.readAt } };
  }

  const [raced] = await db
    .select({ id: accountNotifications.id, readAt: accountNotifications.readAt })
    .from(accountNotifications)
    .where(
      and(
        eq(accountNotifications.id, notificationId),
        eq(accountNotifications.accountId, accountId),
      ),
    );
  if (!raced || raced.readAt === null) return { ok: false, reason: "not_found" };
  return { ok: true, output: { id: raced.id, readAt: raced.readAt } };
}
