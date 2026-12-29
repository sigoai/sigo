import { and, eq } from "drizzle-orm";

import { openDatabase } from "./database.ts";
import {
  workspaceAccessRequests as requests,
  workspaceInvitations as invites,
  workspaceInviteLinks as links,
  workspaceMemberships as members,
  workspaceOwnershipTransfers as transfers,
  workspaces,
} from "./schema.ts";

export async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

// One D1 batch is one read transaction. Bind the complete authorization surface, including
// email and link rotation, without copying email addresses, bearer material or request text.
export async function readGrants(binding: D1Database, id: string) {
  const db = openDatabase(binding);
  const [registry, roster, invitations, link, offers, pending] = await db.batch([
    db
      .select({
        key: workspaces.key,
        owner: workspaces.ownerAccountId,
        version: workspaces.version,
        rosterVersion: workspaces.rosterVersion,
        deletedAt: workspaces.deletedAt,
        membersCanInvite: workspaces.membersCanInvite,
      })
      .from(workspaces)
      .where(eq(workspaces.id, id)),
    db
      .select({ accountId: members.accountId, role: members.role })
      .from(members)
      .where(eq(members.workspaceId, id))
      .orderBy(members.accountId),
    db
      .select({
        id: invites.id,
        email: invites.email,
        token: invites.tokenHash,
        role: invites.role,
        by: invites.invitedBy,
        expiresAt: invites.expiresAt,
      })
      .from(invites)
      .where(and(eq(invites.workspaceId, id), eq(invites.status, "pending")))
      .orderBy(invites.id),
    db.select().from(links).where(eq(links.workspaceId, id)),
    db
      .select({ id: transfers.id, from: transfers.fromAccountId, to: transfers.toAccountId })
      .from(transfers)
      .where(and(eq(transfers.workspaceId, id), eq(transfers.status, "pending")))
      .orderBy(transfers.id),
    db
      .select({ id: requests.id, accountId: requests.accountId })
      .from(requests)
      .where(and(eq(requests.workspaceId, id), eq(requests.status, "pending")))
      .orderBy(requests.id),
  ]);
  const workspace = registry[0];
  if (!workspace) return null;
  if (
    roster.filter((m) => m.role === "owner").length !== 1 ||
    !roster.some((m) => m.role === "owner" && m.accountId === workspace.owner) ||
    roster.some((m) => !["owner", "member", "guest"].includes(m.role))
  )
    throw new Error("Invalid Workspace ownership");
  return {
    id,
    ...workspace,
    members: roster,
    invitations: await Promise.all(
      invitations.map(async ({ email, token, ...rest }) => ({
        id: rest.id,
        role: rest.role,
        by: rest.by,
        expiresAt: rest.expiresAt,
        proof: await digest(JSON.stringify([email, token])),
      })),
    ),
    link: link[0]
      ? {
          proof: await digest(JSON.stringify(link[0])),
          role: link[0].role,
          enabled: link[0].enabled,
        }
      : null,
    offers,
    pending,
  };
}
