import { and, eq, gt, isNull, sql } from "drizzle-orm";

import {
  ACCESS_REQUEST_COOLDOWN_MS,
  type CreateAccessRequestInput,
  type CreateAccessRequestOutput,
} from "../contract.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import {
  resolveTargetWorkspaceId,
  type AccessRequestStoreRefusal,
} from "./access-request-shared.ts";
import { admissionProof } from "./lark-admission.ts";
import { workspaceAccessRequests, workspaceMemberships, workspaces } from "./schema.ts";
import type { WorkspacesDatabase, WriteContext } from "./workspace-queries.ts";

// Creating a pending Access request from a resource reference, with its cooldown and pending checks.

/**
 * Creates a pending Access request for a non-member referencing a Workspace resource.
 * Enforces: already-member check, 24-hour per-Account per-Workspace cooldown, and at most one pending request per Workspace.
 * Output intentionally excludes Workspace name, key, color, and item name.
 */
export async function createAccessRequest(
  db: WorkspacesDatabase,
  write: WriteContext,
  input: CreateAccessRequestInput,
): Promise<
  { readonly ok: true; readonly output: CreateAccessRequestOutput } | AccessRequestStoreRefusal
> {
  const workspaceId = await resolveTargetWorkspaceId(db, input.target);
  if (!workspaceId) return { ok: false, reason: "not_found" };

  const [existingMembership] = await db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, write.accountId),
      ),
    );
  if (existingMembership) return { ok: false, reason: "already_member" };

  const cooldownSince = write.now - ACCESS_REQUEST_COOLDOWN_MS;
  const [recentRequest] = await db
    .select({ id: workspaceAccessRequests.id })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.accountId, write.accountId),
        eq(workspaceAccessRequests.workspaceId, workspaceId),
        gt(workspaceAccessRequests.createdAt, cooldownSince),
      ),
    )
    .limit(1);
  if (recentRequest) return { ok: false, reason: "access_request_rate_limited" };

  const [existingPending] = await db
    .select({ id: workspaceAccessRequests.id })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.workspaceId, workspaceId),
        eq(workspaceAccessRequests.accountId, write.accountId),
        eq(workspaceAccessRequests.status, "pending"),
      ),
    )
    .limit(1);
  if (existingPending) return { ok: false, reason: "access_request_already_pending" };

  const requestId = uuidv7(write.now);
  const note = input.message && input.message.length > 0 ? input.message : null;

  const workspaceLive = sql<boolean>`exists (select 1 from ${workspaces} where ${workspaces.id} = ${workspaceId} and ${workspaces.deletedAt} is null)`;
  const notMember = sql<boolean>`not exists (select 1 from ${workspaceMemberships} where ${workspaceMemberships.workspaceId} = ${workspaceId} and ${workspaceMemberships.accountId} = ${write.accountId})`;
  const outsideCooldown = sql<boolean>`not exists (select 1 from ${workspaceAccessRequests} where ${workspaceAccessRequests.accountId} = ${write.accountId} and ${workspaceAccessRequests.workspaceId} = ${workspaceId} and ${workspaceAccessRequests.createdAt} > ${cooldownSince})`;
  const noPending = sql<boolean>`not exists (select 1 from ${workspaceAccessRequests} where ${workspaceAccessRequests.workspaceId} = ${workspaceId} and ${workspaceAccessRequests.accountId} = ${write.accountId} and ${workspaceAccessRequests.status} = 'pending')`;

  const proof = admissionProof(db, workspaceId, write.accountId);
  const [inserted] = await db
    .insert(workspaceAccessRequests)
    .select(
      db
        .select({
          id: sql`${requestId}`.as("id"),
          workspaceId: sql`${workspaceId}`.as("workspace_id"),
          accountId: sql`${write.accountId}`.as("account_id"),
          message: sql`${note}`.as("message"),
          status: sql`'pending'`.as("status"),
          decidedBy: sql`null`.as("decided_by"),
          decidedAt: sql`null`.as("decided_at"),
          createdAt: sql`${write.now}`.as("created_at"),
        })
        .from(sql`(select 1)`)
        .where(
          and(
            workspaceLive,
            notMember,
            outsideCooldown,
            noPending,
            write.accountNotDeleting,
            proof.allowed,
          ),
        ),
    )
    .returning({ id: workspaceAccessRequests.id, createdAt: workspaceAccessRequests.createdAt });

  if (inserted) {
    return {
      ok: true,
      output: { id: inserted.id, status: "pending", createdAt: inserted.createdAt },
    };
  }

  // Re-diagnose the race cleanly.
  const [racedMember] = await db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, write.accountId),
      ),
    );
  if (racedMember) return { ok: false, reason: "already_member" };

  const [racedRecent] = await db
    .select({ id: workspaceAccessRequests.id })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.accountId, write.accountId),
        eq(workspaceAccessRequests.workspaceId, workspaceId),
        gt(workspaceAccessRequests.createdAt, cooldownSince),
      ),
    )
    .limit(1);
  if (racedRecent) return { ok: false, reason: "access_request_rate_limited" };

  const [racedPending] = await db
    .select({ id: workspaceAccessRequests.id })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.workspaceId, workspaceId),
        eq(workspaceAccessRequests.accountId, write.accountId),
        eq(workspaceAccessRequests.status, "pending"),
      ),
    )
    .limit(1);
  if (racedPending) return { ok: false, reason: "access_request_already_pending" };

  const [stillLive] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.deletedAt)));
  if (!stillLive) return { ok: false, reason: "not_found" };

  const [verified] = await db
    .select({ allowed: sql<number>`${proof.allowed}` })
    .from(sql`(select 1)`);
  if (!verified?.allowed) return { ok: false, reason: "lark_verification_required" };
  return { ok: false, reason: "account_deleting" };
}
