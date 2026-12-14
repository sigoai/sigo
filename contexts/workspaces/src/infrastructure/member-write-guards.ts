import { and, eq, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import {
  workspaceRoleSchema,
  type AssignableWorkspaceRole,
  type WorkspaceRole,
} from "../contract.ts";
import { workspaceMemberships, workspaces } from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

// SQL guards and helpers shared by the membership writes, so every batch statement keys off the same
// liveness, role, and reassignment predicates.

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

/** SQL boolean: `workspaceId` is live and, when `ownerAccountId` is set, still owned by that Account. */
export function liveWorkspaceExists(
  db: WorkspacesDatabase,
  workspaceId: string,
  ownerAccountId?: string,
): SQL<boolean> {
  const query = db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, workspaceId),
        isNull(workspaces.deletedAt),
        ownerAccountId === undefined ? undefined : eq(workspaces.ownerAccountId, ownerAccountId),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

/** SQL boolean: `accountId` holds an active non-Owner membership in `workspaceId` (optionally with `expectedRole`). */
export function activeNonOwnerExists(
  db: WorkspacesDatabase,
  workspaceId: string,
  accountId: string,
  expectedRole?: AssignableWorkspaceRole,
): SQL<boolean> {
  const query = db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, accountId),
        expectedRole === undefined
          ? ne(workspaceMemberships.role, "owner")
          : eq(workspaceMemberships.role, expectedRole),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

/** SQL boolean: `reassignTo` is an active Owner or Member in `workspaceId` other than `departingAccountId`. */
export function validReassignTargetExists(
  db: WorkspacesDatabase,
  workspaceId: string,
  reassignTo: string,
  departingAccountId: string,
): SQL<boolean> {
  if (reassignTo === departingAccountId) return sql<boolean>`0`;
  const query = db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, reassignTo),
        inArray(workspaceMemberships.role, ["owner", "member"]),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

export function nonEmptyBatch(
  effects: readonly BatchItem<"sqlite">[],
  insertEvent: BatchItem<"sqlite">,
  mutate: BatchItem<"sqlite">,
): [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]] {
  const [first, ...rest] = effects;
  return first ? [first, ...rest, insertEvent, mutate] : [insertEvent, mutate];
}
