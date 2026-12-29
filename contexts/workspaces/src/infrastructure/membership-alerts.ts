import { and, eq, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import { alwaysAllowWorkspaceEntitlement } from "../application/workspace-entitlement.ts";
import type {
  WorkspaceInboxInvitationItem,
  WorkspaceInboxOwnershipTransferItem,
} from "../contract.ts";
import { listPendingInvitationsForInbox, listPendingTransfersForInbox } from "./inbox-items.ts";
import type { MemberProfiles } from "./member-store.ts";
import {
  workspaceMembershipAlerts as alerts,
  workspaceInvitations,
  workspaceMemberEvents,
  workspaceOwnershipTransfers,
} from "./schema.ts";
import type { WorkspacesDatabase, WriteContext } from "./workspace-queries.ts";

/** A guarded insert in the same D1 batch as the cause. A lost invitation race must not announce a different token. */
export function enqueueMembershipAlert(
  db: WorkspacesDatabase,
  write: WriteContext,
  workspaceId: string,
  accountId: string | undefined,
  subject: { id: string; tokenHash: string; revision: string } | { id: string },
): BatchItem<"sqlite"> {
  const invitation = "tokenHash" in subject;
  const current = invitation
    ? sql`exists (select 1 from ${workspaceInvitations} where id=${subject.id} and token_hash=${subject.tokenHash})`
    : sql`exists (select 1 from ${workspaceOwnershipTransfers} where id=${subject.id})`;
  return db
    .insert(alerts)
    .select(
      db
        .select({
          id: sql`${subject.id}`.as("id"),
          accountId: sql`${accountId ?? null}`.as("account_id"),
          workspaceId: sql`${workspaceId}`.as("workspace_id"),
          kind: sql`${invitation ? "invitation" : "ownership_transfer"}`.as("kind"),
          revision: sql`${invitation ? subject.revision : subject.id}`.as("revision"),
          createdAt: sql`${write.now}`.as("created_at"),
          due: sql`${write.now + 10_000}`.as("due"),
          attempts: sql`0`.as("attempts"),
        })
        .from(sql`(select 1)`)
        .where(and(current, sql`${accountId ?? null} is not null`)),
    )
    .onConflictDoUpdate({
      target: [alerts.id, alerts.accountId],
      set: {
        revision: sql`excluded.revision`,
        createdAt: write.now,
        due: write.now + 10_000,
        attempts: 0,
      },
    });
}

type Alert = typeof alerts.$inferSelect;
type Item = WorkspaceInboxInvitationItem | WorkspaceInboxOwnershipTransferItem;

async function currentItem(
  db: WorkspacesDatabase,
  memberProfiles: MemberProfiles,
  row: Alert,
  now: number,
) {
  const deps = { memberProfiles, entitlement: alwaysAllowWorkspaceEntitlement };
  const [caller] = await memberProfiles([row.accountId]);
  if (!caller) return;
  const items =
    row.kind === "invitation"
      ? await listPendingInvitationsForInbox(db, deps, row.accountId, caller, now)
      : await listPendingTransfersForInbox(db, deps, row.accountId);
  const item = items.find((entry) => entry.id === row.id);
  if (item?.kind !== "invitation" || row.due === null || row.due > now) return item;
  // A resend can come from the Owner on behalf of another inviter. Use the person
  // who sent this revision, as in the invitation email.
  const [event] = await db
    .select({ actor: workspaceMemberEvents.actorAccountId })
    .from(workspaceMemberEvents)
    .where(eq(workspaceMemberEvents.id, row.revision));
  if (!event?.actor) return item;
  const [actor] = await memberProfiles([event.actor]);
  return actor ? { ...item, inviterName: actor.name } : item;
}

export async function deliverMembershipAlerts(
  db: WorkspacesDatabase,
  memberProfiles: MemberProfiles,
  workspaceId: string,
  now: number,
  send: (alert: Alert, item: Item | undefined) => Promise<void>,
): Promise<number | null> {
  const rows = await db.select().from(alerts).where(eq(alerts.workspaceId, workspaceId));
  let next: number | null = null;
  for (const row of rows) {
    const match = and(
      eq(alerts.id, row.id),
      eq(alerts.accountId, row.accountId),
      eq(alerts.revision, row.revision),
    );
    const item = await currentItem(db, memberProfiles, row, now);
    if (!item) {
      await send(row, undefined).catch(() => undefined);
      await db.delete(alerts).where(match);
      continue;
    }
    if (item.kind === "invitation") next = Math.min(next ?? item.expiresAt, item.expiresAt);
    if (row.due === null) continue;
    let due: number | null = row.due;
    if (due <= now) {
      const expires = row.createdAt + 24 * 60 * 60 * 1000;
      due = null;
      if (now < expires && item.createdAt === row.createdAt) {
        try {
          await send(row, item);
        } catch {
          const retry = now + 30_000 * 2 ** row.attempts;
          if (retry < expires) due = retry;
        }
      }
      await db
        .update(alerts)
        .set({ due, attempts: row.attempts + 1 })
        .where(match);
    }
    if (due !== null) next = Math.min(next ?? due, due);
  }
  return next;
}
