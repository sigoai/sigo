import { and, eq, isNull, sql, type SQL } from "drizzle-orm";

import {
  workspaceOwnershipTransferSchema,
  workspaceRoleSchema,
  type WorkspaceOwnershipTransfer,
  type WorkspaceRole,
} from "../contract.ts";
import type { MemberProfiles } from "./member-store.ts";
import { workspaceMemberships, workspaceOwnershipTransfers, workspaces } from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

// Shared ownership transfer lookups and SQL guards used by the offer and response paths.

export async function memberRole(
  db: WorkspacesDatabase,
  workspaceId: string,
  accountId: string,
): Promise<WorkspaceRole | undefined> {
  const [row] = await db
    .select({ role: workspaceMemberships.role })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, accountId),
      ),
    );
  return row ? workspaceRoleSchema.parse(row.role) : undefined;
}

export async function formatTransfer(
  profiles: MemberProfiles,
  row: {
    readonly id: string;
    readonly workspaceId: string;
    readonly fromAccountId: string;
    readonly toAccountId: string;
    readonly createdAt: number;
  },
): Promise<WorkspaceOwnershipTransfer> {
  const list = await profiles([row.fromAccountId, row.toAccountId]);
  const names = new Map(list.map((profile) => [profile.id, profile.name]));
  return workspaceOwnershipTransferSchema.parse({
    id: row.id,
    workspaceId: row.workspaceId,
    fromAccountId: row.fromAccountId,
    fromName: names.get(row.fromAccountId) ?? "Someone",
    toAccountId: row.toAccountId,
    toName: names.get(row.toAccountId) ?? "Someone",
    createdAt: row.createdAt,
  });
}

export function liveOwnedWorkspaceExists(
  db: WorkspacesDatabase,
  workspaceId: string,
  ownerAccountId: string,
): SQL<boolean> {
  const query = db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, workspaceId),
        eq(workspaces.ownerAccountId, ownerAccountId),
        isNull(workspaces.deletedAt),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

export function activeRoleExists(
  db: WorkspacesDatabase,
  workspaceId: string,
  accountId: string,
  role: WorkspaceRole,
): SQL<boolean> {
  const query = db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, accountId),
        eq(workspaceMemberships.role, role),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

export function pendingTransferExists(db: WorkspacesDatabase, workspaceId: string): SQL<boolean> {
  const query = db
    .select({ id: workspaceOwnershipTransfers.id })
    .from(workspaceOwnershipTransfers)
    .where(
      and(
        eq(workspaceOwnershipTransfers.workspaceId, workspaceId),
        eq(workspaceOwnershipTransfers.status, "pending"),
      ),
    );
  return sql<boolean>`exists ${query}`;
}
