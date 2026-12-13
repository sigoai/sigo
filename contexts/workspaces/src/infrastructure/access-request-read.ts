import { and, desc, eq } from "drizzle-orm";

import type {
  AccessRequestStatusOutput,
  AccessRequestTarget,
  WorkspaceAccessRequest,
} from "../contract.ts";
import {
  checkApproveAccess,
  resolveTargetWorkspaceId,
  type AccessRequestStoreRefusal,
} from "./access-request-shared.ts";
import type { MemberProfiles } from "./member-store.ts";
import { workspaceAccessRequests, workspaceMemberships } from "./schema.ts";
import type { WorkspacesDatabase, WriteContext } from "./workspace-queries.ts";

// Read and withdraw paths for Access requests: the caller's own status, the pending list, and
// withdrawing a request before anyone decides it.

/**
 * Returns whether the caller already has a pending Access request (or active membership) for `target`.
 * Never discloses whether an unknown/deleted Workspace exists.
 */
export async function readAccessRequestStatus(
  db: WorkspacesDatabase,
  accountId: string,
  target: AccessRequestTarget,
): Promise<AccessRequestStatusOutput> {
  const workspaceId = await resolveTargetWorkspaceId(db, target);
  if (!workspaceId) return { status: "none" };

  const [member] = await db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, accountId),
      ),
    );
  if (member) return { status: "alreadyMember", workspaceId };

  const [pending] = await db
    .select({ id: workspaceAccessRequests.id, createdAt: workspaceAccessRequests.createdAt })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.workspaceId, workspaceId),
        eq(workspaceAccessRequests.accountId, accountId),
        eq(workspaceAccessRequests.status, "pending"),
      ),
    );
  if (pending) return { status: "pending", id: pending.id, createdAt: pending.createdAt };
  return { status: "none" };
}

/**
 * Withdraws the caller's own pending Access request. Idempotent if already withdrawn; refuses with
 * `not_found` for foreign/unknown requests and `access_request_already_decided` once approved or declined.
 */
export async function withdrawAccessRequest(
  db: WorkspacesDatabase,
  write: WriteContext,
  requestId: string,
): Promise<{ readonly ok: true; readonly withdrawn: true } | AccessRequestStoreRefusal> {
  const [row] = await db
    .select({
      id: workspaceAccessRequests.id,
      status: workspaceAccessRequests.status,
    })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.id, requestId),
        eq(workspaceAccessRequests.accountId, write.accountId),
      ),
    );
  if (!row) return { ok: false, reason: "not_found" };
  if (row.status === "withdrawn") return { ok: true, withdrawn: true };
  if (row.status !== "pending") return { ok: false, reason: "access_request_already_decided" };

  const [updated] = await db
    .update(workspaceAccessRequests)
    .set({ status: "withdrawn", decidedAt: write.now })
    .where(
      and(
        eq(workspaceAccessRequests.id, requestId),
        eq(workspaceAccessRequests.accountId, write.accountId),
        eq(workspaceAccessRequests.status, "pending"),
        write.accountNotDeleting,
      ),
    )
    .returning({ id: workspaceAccessRequests.id });

  if (updated) return { ok: true, withdrawn: true };

  const [raced] = await db
    .select({ status: workspaceAccessRequests.status })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.id, requestId),
        eq(workspaceAccessRequests.accountId, write.accountId),
      ),
    );
  if (!raced) return { ok: false, reason: "not_found" };
  if (raced.status === "withdrawn") return { ok: true, withdrawn: true };
  if (raced.status !== "pending") return { ok: false, reason: "access_request_already_decided" };
  return { ok: false, reason: "account_deleting" };
}

/** Lists pending Access requests for a Workspace, newest first (requires invite permission). */
export async function listPendingAccessRequests(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
  workspaceId: string,
): Promise<
  { readonly ok: true; readonly requests: WorkspaceAccessRequest[] } | AccessRequestStoreRefusal
> {
  const access = await checkApproveAccess(db, accountId, workspaceId);
  if (!access.ok) return access;

  const rows = await db
    .select({
      id: workspaceAccessRequests.id,
      workspaceId: workspaceAccessRequests.workspaceId,
      accountId: workspaceAccessRequests.accountId,
      message: workspaceAccessRequests.message,
      createdAt: workspaceAccessRequests.createdAt,
    })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.workspaceId, workspaceId),
        eq(workspaceAccessRequests.status, "pending"),
      ),
    )
    .orderBy(desc(workspaceAccessRequests.createdAt), desc(workspaceAccessRequests.id));

  if (rows.length === 0) return { ok: true, requests: [] };

  const requesterProfiles = await profiles([...new Set(rows.map((row) => row.accountId))]);
  const profileMap = new Map(requesterProfiles.map((profile) => [profile.id, profile]));

  return {
    ok: true,
    requests: rows.map((row) => {
      const profile = profileMap.get(row.accountId);
      return {
        id: row.id,
        workspaceId: row.workspaceId,
        accountId: row.accountId,
        requesterName: profile?.name ?? "Unknown user",
        requesterEmail: profile?.email ?? "",
        message: row.message,
        createdAt: row.createdAt,
      };
    }),
  };
}
