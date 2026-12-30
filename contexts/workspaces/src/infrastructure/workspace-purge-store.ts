import { and, ne, exists, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { WorkspaceStorePort } from "../application/workspace-store-port.ts";
import { readWorkspaceRosterSnapshot } from "./roster-store.ts";
import {
  accountNotifications,
  workspaceAccessRequests,
  workspaceInvitations,
  workspaceInviteLinks,
  workspaceKeyAliases,
  workspaceMemberEvents,
  workspaceMembershipAlerts,
  workspaceMemberships,
  workspaceMentionSummaries,
  workspaceOwnershipTransfers,
  workspaces,
} from "./schema.ts";
import { workspacePurges, workspaceCleanupDeliveries } from "./workspace-purge-schema.ts";
import { memberCount, restorableSince, type WorkspacesDatabase } from "./workspace-queries.ts";

type Delivery = typeof workspaceCleanupDeliveries.$inferSelect;
type Target = typeof workspaces.$inferSelect;

export async function readWorkspacePurge(
  db: WorkspacesDatabase,
  workspaceId: string,
): Promise<typeof workspacePurges.$inferSelect | undefined> {
  const [decision] = await db
    .select()
    .from(workspacePurges)
    .where(eq(workspacePurges.workspaceId, workspaceId));
  return decision;
}

/** An upload admitted before deletion can finish after the first R2 prefix sweep. */
export async function queueLateWorkspacePurge(
  db: WorkspacesDatabase,
  workspaceId: string,
): Promise<boolean> {
  const [queued] = await db
    .insert(workspaceCleanupDeliveries)
    .select(
      db
        .select({
          id: sql<string>`${crypto.randomUUID()}`.as("id"),
          workspaceId: workspacePurges.workspaceId,
          token: sql<null>`null`.as("token"),
          intent: sql<null>`null`.as("intent"),
        })
        .from(workspacePurges)
        .where(eq(workspacePurges.workspaceId, workspaceId)),
    )
    .returning({ id: workspaceCleanupDeliveries.id });
  return !!queued;
}

async function deliver(db: WorkspacesDatabase, store: WorkspaceStorePort, delivery: Delivery) {
  const { id, workspaceId, token } = delivery;
  if (token !== null) {
    await store.finishPurge(workspaceId, token);
    await db
      .update(workspaceCleanupDeliveries)
      .set({ token: null })
      .where(eq(workspaceCleanupDeliveries.id, id));
  }
  if (await readWorkspacePurge(db, workspaceId)) {
    await store.notifyWorkspacePurged(workspaceId);
  } else {
    const snapshot = await readWorkspaceRosterSnapshot(db, workspaceId);
    if (!snapshot) throw new Error("Missing Workspace cleanup decision");
    await store.pushRoster(snapshot);
  }
  await db.delete(workspaceCleanupDeliveries).where(eq(workspaceCleanupDeliveries.id, id));
}

const intentSchema = z.object({
  version: z.int().positive(),
  rosterVersion: z.int().nonnegative(),
  deletedAt: z.int().nullable(),
  accountId: z.string().min(1).optional(),
  owned: z.boolean(),
});

// Persist the operation identity before acquiring the grant journal intent. A crash
// before the D1 batch must resume that exact intent, never issue a second revocation.
async function schedule(
  db: WorkspacesDatabase,
  store: WorkspaceStorePort,
  row: Target,
  now: number,
  accountId?: string,
) {
  const { id: workspaceId, version, rosterVersion, deletedAt } = row;
  const intent = JSON.stringify({
    version,
    rosterVersion,
    deletedAt,
    accountId,
    owned: accountId === undefined || accountId === row.ownerAccountId,
  });
  const [delivery] = await db
    .insert(workspaceCleanupDeliveries)
    .values({ id: crypto.randomUUID(), workspaceId, intent })
    .onConflictDoNothing()
    .returning();
  if (delivery) return resume(db, store, delivery, now);
  const [pending] = await db
    .select()
    .from(workspaceCleanupDeliveries)
    .where(
      and(
        eq(workspaceCleanupDeliveries.workspaceId, workspaceId),
        eq(workspaceCleanupDeliveries.intent, intent),
      ),
    );
  if (!pending) throw new Error("Another Workspace cleanup is pending");
  return resume(db, store, pending, now);
}

async function resume(
  db: WorkspacesDatabase,
  store: WorkspaceStorePort,
  entry: Delivery,
  now: number,
) {
  if (entry.intent === null) return deliver(db, store, entry);
  const row = intentSchema.parse(JSON.parse(entry.intent) as unknown);
  const { workspaceId, id } = entry;
  const { accountId } = row;
  const token = await store.beginPurge(workspaceId, accountId, id);
  if (token === null) throw new Error("Could not verify Workspace grants before cleanup");
  const delivery = { ...entry, token, intent: null };
  const active = and(
    eq(workspaceCleanupDeliveries.id, id),
    eq(workspaceCleanupDeliveries.intent, entry.intent),
  );
  const current = and(
    exists(db.select().from(workspaceCleanupDeliveries).where(active)),
    eq(workspaces.id, workspaceId),
    eq(workspaces.version, row.version),
    eq(workspaces.rosterVersion, row.rosterVersion),
    row.deletedAt === null ? isNull(workspaces.deletedAt) : eq(workspaces.deletedAt, row.deletedAt),
  );
  const commit = db
    .update(workspaceCleanupDeliveries)
    .set({ token: delivery.token, intent: null })
    .where(active);
  if (!row.owned) {
    if (!accountId) throw new Error("Missing departing Account");
    const target = and(current, ne(workspaces.ownerAccountId, accountId));
    const eligible = exists(db.select().from(workspaces).where(target));
    // Bump the roster last so all other statements still see the original version.
    const [matched] = await db.batch([
      db.select({ id: workspaces.id }).from(workspaces).where(target),
      db
        .delete(workspaceMemberships)
        .where(
          and(
            eligible,
            eq(workspaceMemberships.workspaceId, workspaceId),
            eq(workspaceMemberships.accountId, accountId),
          ),
        ),
      db
        .delete(workspaceAccessRequests)
        .where(
          and(
            eligible,
            eq(workspaceAccessRequests.workspaceId, workspaceId),
            eq(workspaceAccessRequests.accountId, accountId),
          ),
        ),
      db
        .delete(workspaceOwnershipTransfers)
        .where(
          and(
            eligible,
            eq(workspaceOwnershipTransfers.workspaceId, workspaceId),
            transfersOf(accountId),
          ),
        ),
      db
        .update(workspaceInvitations)
        .set({ status: "revoked", respondedAt: now })
        .where(
          and(
            eligible,
            eq(workspaceInvitations.workspaceId, workspaceId),
            eq(workspaceInvitations.invitedBy, accountId),
            eq(workspaceInvitations.status, "pending"),
          ),
        ),
      db
        .update(workspaces)
        .set({ rosterVersion: sql`${workspaces.rosterVersion} + 1` })
        .where(target),
      commit,
    ]);
    await deliver(db, store, delivery);
    if (!matched.length) throw new Error("Workspace changed during Account departure");
    return;
  }
  // Every statement sees the same deletion or ownership predicate. The decision,
  // retry address and removal commit together, even when the RPC never starts.
  const doomed = and(
    current,
    accountId === undefined
      ? lte(workspaces.deletedAt, restorableSince(now))
      : and(
          eq(workspaces.ownerAccountId, accountId),
          or(isNotNull(workspaces.deletedAt), lte(memberCount, 1)),
        ),
  );
  const ids = db.select({ id: workspaces.id }).from(workspaces).where(doomed);
  const decision = db.insert(workspacePurges).select(
    db
      .select({
        workspaceId: workspaces.id,
        version: workspaces.version,
        rosterVersion: workspaces.rosterVersion,
        deletedAt: workspaces.deletedAt,
        decidedAt: sql<number>`${now}`.as("decided_at"),
        reason: sql<string>`${accountId === undefined ? "expiry" : "account"}`.as("reason"),
      })
      .from(workspaces)
      .where(doomed),
  );
  const [written] = await db.batch([
    decision.returning({ id: workspacePurges.workspaceId }),
    db.delete(workspaceMemberships).where(inArray(workspaceMemberships.workspaceId, ids)),
    db.delete(workspaceInvitations).where(inArray(workspaceInvitations.workspaceId, ids)),
    db.delete(workspaceInviteLinks).where(inArray(workspaceInviteLinks.workspaceId, ids)),
    db.delete(workspaceAccessRequests).where(inArray(workspaceAccessRequests.workspaceId, ids)),
    db
      .delete(workspaceOwnershipTransfers)
      .where(inArray(workspaceOwnershipTransfers.workspaceId, ids)),
    db.delete(workspaceMentionSummaries).where(inArray(workspaceMentionSummaries.workspaceId, ids)),
    db.delete(workspaceMembershipAlerts).where(inArray(workspaceMembershipAlerts.workspaceId, ids)),
    db.delete(workspaceKeyAliases).where(inArray(workspaceKeyAliases.workspaceId, ids)),
    db.delete(workspaceMemberEvents).where(inArray(workspaceMemberEvents.workspaceId, ids)),
    db.delete(workspaces).where(doomed),
    commit,
  ]);
  await deliver(db, store, delivery);
  if (!written.length && accountId !== undefined)
    throw new Error("Workspace ownership changed during Account deletion");
}

async function runCleanup(jobs: Promise<void>[]) {
  const results = await Promise.allSettled(jobs);
  const failures = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
  if (failures.length) throw new AggregateError(failures, "Workspace cleanup incomplete");
}

export async function purgeExpiredWorkspaces(
  db: WorkspacesDatabase,
  now: number,
  store: WorkspaceStorePort,
): Promise<void> {
  const pending = await db.select().from(workspaceCleanupDeliveries);
  const expired = await db
    .select()
    .from(workspaces)
    .where(lte(workspaces.deletedAt, restorableSince(now)));
  const scheduled = new Set(pending.map((entry) => entry.workspaceId));
  await runCleanup([
    ...pending.map((entry) => resume(db, store, entry, now)),
    ...expired.filter((row) => !scheduled.has(row.id)).map((row) => schedule(db, store, row, now)),
  ]);
}

function transfersOf(accountId: string) {
  return or(
    eq(workspaceOwnershipTransfers.toAccountId, accountId),
    eq(workspaceOwnershipTransfers.fromAccountId, accountId),
  );
}

export async function purgeAccountWorkspaces(
  db: WorkspacesDatabase,
  accountId: string,
  store: WorkspaceStorePort,
): Promise<void> {
  const affected = await db
    .select()
    .from(workspaces)
    .where(
      or(
        eq(workspaces.ownerAccountId, accountId),
        // A former member may still own a private View in a historical point.
        inArray(
          workspaces.id,
          db
            .select({ id: workspaceMemberEvents.workspaceId })
            .from(workspaceMemberEvents)
            .where(eq(workspaceMemberEvents.subjectAccountId, accountId)),
        ),
        inArray(
          workspaces.id,
          db
            .select({ id: workspaceMemberships.workspaceId })
            .from(workspaceMemberships)
            .where(eq(workspaceMemberships.accountId, accountId)),
        ),
        inArray(
          workspaces.id,
          db
            .select({ id: workspaceAccessRequests.workspaceId })
            .from(workspaceAccessRequests)
            .where(eq(workspaceAccessRequests.accountId, accountId)),
        ),
        inArray(
          workspaces.id,
          db
            .select({ id: workspaceOwnershipTransfers.workspaceId })
            .from(workspaceOwnershipTransfers)
            .where(transfersOf(accountId)),
        ),
        inArray(
          workspaces.id,
          db
            .select({ id: workspaceInvitations.workspaceId })
            .from(workspaceInvitations)
            .where(
              and(
                eq(workspaceInvitations.invitedBy, accountId),
                eq(workspaceInvitations.status, "pending"),
              ),
            ),
        ),
      ),
    );
  await db.batch([
    db.delete(accountNotifications).where(eq(accountNotifications.accountId, accountId)),
    db.delete(workspaceMentionSummaries).where(eq(workspaceMentionSummaries.accountId, accountId)),
    db.delete(workspaceMembershipAlerts).where(eq(workspaceMembershipAlerts.accountId, accountId)),
  ]);
  await runCleanup(affected.map((row) => schedule(db, store, row, Date.now(), accountId)));
}
