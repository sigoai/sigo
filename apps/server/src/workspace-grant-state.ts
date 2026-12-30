import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { openDatabase } from "./database.ts";
import {
  workspaceAccessRequests as requests,
  workspaceInvitations as invites,
  workspaceInviteLinks as links,
  workspaceMemberships as members,
  workspaceOwnershipTransfers as transfers,
  workspaces,
  workspaceLarkApps,
} from "./schema.ts";

// The journal compares serialized snapshots, so every path must write the same field order.
export function memberGrant({
  accountId,
  role,
  paused,
  verifiedAt,
  deadline,
}: {
  accountId: string;
  role: string;
  paused?: boolean | number | undefined;
  verifiedAt?: number | null | undefined;
  deadline?: number | null | undefined;
}) {
  return {
    accountId,
    role,
    paused: paused ? (true as const) : undefined,
    verifiedAt: verifiedAt ?? undefined,
    deadline: deadline ?? undefined,
  };
}

export function isBaseline(operation: string) {
  return operation === "baseline" || operation === "verified-baseline";
}

export async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

// One D1 batch is one read transaction. Bind the complete authorization surface, including
// email and link rotation, without copying email addresses, bearer material or request text.
export async function readGrants(binding: D1Database, id: string) {
  const db = openDatabase(binding);
  const [registry, roster, invitations, link, offers, pending, verification] = await db.batch([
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
      .select({
        accountId: members.accountId,
        role: members.role,
        paused: members.paused,
        verifiedAt: members.verifiedAt,
        deadline: members.verificationDeadline,
      })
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
    db.select().from(workspaceLarkApps).where(eq(workspaceLarkApps.workspaceId, id)),
  ]);
  const workspace = registry[0];
  if (!workspace) return null;
  if (
    roster.filter((m) => m.role === "owner").length !== 1 ||
    !roster.some((m) => m.role === "owner" && m.accountId === workspace.owner) ||
    roster.some(
      (m) =>
        !["owner", "member", "guest"].includes(m.role) ||
        (m.paused !== 0 && (m.paused !== 1 || m.role !== "member")),
    )
  )
    throw new Error("Invalid Workspace ownership");
  return {
    id,
    ...workspace,
    members: roster.map(memberGrant),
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
    ...(verification[0]?.enabledAt != null && {
      verification: {
        connectionId: verification[0].connectionId,
        enabledAt: verification[0].enabledAt,
        ...(verification[0].autoJoin && { autoJoin: true as const }),
      },
    }),
  };
}

export const beforeSchema = z.object({
  key: z.string(),
  owner: z.string(),
  version: z.int(),
  rosterVersion: z.int(),
  deletedAt: z.number().nullable(),
  membersCanInvite: z.boolean(),
  members: z.array(
    z.object({
      accountId: z.string(),
      role: z.string(),
      paused: z.literal(true).optional(),
      verifiedAt: z.int().optional(),
      deadline: z.int().optional(),
    }),
  ),
  invitations: z.array(
    z.object({
      id: z.string(),
      role: z.string(),
      by: z.string(),
      expiresAt: z.number(),
      proof: z.string(),
    }),
  ),
  link: z.object({ proof: z.string(), role: z.string(), enabled: z.boolean() }).nullable(),
  offers: z.array(z.object({ id: z.string(), from: z.string(), to: z.string() })),
  pending: z.array(z.object({ id: z.string(), accountId: z.string() })),
  verification: z
    .object({ connectionId: z.string(), enabledAt: z.int(), autoJoin: z.literal(true).optional() })
    .optional(),
});

const unchanged = (items: readonly unknown[], value: unknown) =>
  items.some((item) => JSON.stringify(item) === JSON.stringify(value));

export function validChange(
  {
    operation,
    actor,
    subject,
    state,
  }: { operation: string; actor: string | null; subject: string | null; state: string },
  next: Awaited<ReturnType<typeof readGrants>>,
) {
  // A rollback to the exact pre-image must not silently cancel a successful revocation.
  if (operation === "purge" && state === JSON.stringify(next)) return true;
  if (operation === "revokeInvitation" && next?.invitations.some((r) => r.id === subject))
    return false;
  if (operation === "deleteWorkspace" && next?.deletedAt === null) return false;
  if (operation === "restoreWorkspace" && next?.deletedAt !== null) return false;
  if (operation === "cancelWorkspaceTransfer" && next?.offers.length) return false;
  if (operation === "create")
    return (
      next !== null &&
      next.owner === actor &&
      next.members.length === 1 &&
      !next.invitations.length &&
      !next.link &&
      !next.offers.length &&
      !next.pending.length &&
      next.version === 1 &&
      next.rosterVersion === 1 &&
      !next.deletedAt
    );
  const before = beforeSchema.parse(JSON.parse(state));
  if (!next)
    return (
      operation === "purge" && (actor === before.owner || (!actor && before.deletedAt !== null))
    );
  if (
    next.version < before.version ||
    next.version > before.version + 1 ||
    next.rosterVersion < before.rosterVersion ||
    next.rosterVersion > before.rosterVersion + 1
  )
    return false;
  if (
    next.deletedAt !== before.deletedAt &&
    (actor !== before.owner ||
      operation !== (next.deletedAt === null ? "restoreWorkspace" : "deleteWorkspace"))
  )
    return false;
  if (operation === "updateWorkspace" && subject && actor === before.owner) {
    const [key, canInvite] = z
      .tuple([z.string().nullable(), z.boolean().nullable()])
      .parse(JSON.parse(subject));
    if (
      next.membersCanInvite !== (canInvite ?? before.membersCanInvite) ||
      next.key !== (key ?? before.key)
    )
      return false;
  } else if (next.membersCanInvite !== before.membersCanInvite || next.key !== before.key)
    return false;
  if (operation === "resetWorkspaceInviteLink" && next.link?.proof === before.link?.proof)
    return false;
  if (operation === "setWorkspaceInviteLink" && subject) {
    const [enabled, role] = z
      .tuple([z.boolean(), z.string().nullable()])
      .parse(JSON.parse(subject));
    if (enabled !== Boolean(next.link?.enabled) || (enabled && role && role !== next.link?.role))
      return false;
  }

  if (
    JSON.stringify(next.link) !== JSON.stringify(before.link) &&
    !(
      actor === before.owner &&
      (operation === "setWorkspaceInviteLink" || operation === "resetWorkspaceInviteLink")
    )
  )
    return false;
  for (const invite of next.invitations) {
    if (unchanged(before.invitations, invite)) continue;
    if (operation === "resendInvitation" && invite.id === subject) continue;
    if (operation !== "createInvitations" || invite.by !== actor) return false;
  }
  if (
    next.pending.some(
      (r) =>
        !unchanged(before.pending, r) &&
        (operation !== "createAccessRequest" || r.accountId !== actor),
    )
  )
    return false;
  if (
    next.offers.some(
      (r) =>
        !unchanged(before.offers, r) &&
        (operation !== "createWorkspaceTransfer" || r.to !== subject || r.from !== actor),
    )
  )
    return false;
  if (JSON.stringify(next.verification) !== JSON.stringify(before.verification)) return false;
  for (const member of next.members) {
    const previous = before.members.find((m) => m.accountId === member.accountId);
    if (!previous) {
      const proofRequired = member.role === "member" && !!before.verification;
      if (proofRequired !== (member.verifiedAt != null) || member.deadline != null) return false;
    } else if (previous.role !== member.role) {
      if (member.role === "member" && before.verification) {
        if ((member.verifiedAt == null) === (member.deadline == null)) return false;
      } else if (member.verifiedAt != null || member.deadline != null) return false;
    } else if (previous.verifiedAt !== member.verifiedAt || previous.deadline !== member.deadline) {
      return false;
    }
  }
  const paused = new Set(before.members.filter((m) => m.paused).map((m) => m.accountId));
  if (operation === "pauseMember" || operation === "resumeMember") {
    if (
      !subject ||
      actor !== null ||
      !before.members.some((m) => m.accountId === subject && m.role === "member")
    )
      return false;
    const shouldPause = operation === "pauseMember";
    const expectedState = {
      ...z.looseObject({}).parse(JSON.parse(state)),
      rosterVersion: before.rosterVersion + 1,
      members: before.members.map((m) =>
        m.accountId !== subject ? m : memberGrant({ ...m, paused: shouldPause }),
      ),
    };
    return (
      paused.has(subject) !== shouldPause && JSON.stringify(expectedState) === JSON.stringify(next)
    );
  }
  const expected = new Map(before.members.map((m) => [m.accountId, m.role]));
  if (
    operation === "acceptWorkspaceTransfer" &&
    actor &&
    before.offers.some((r) => r.from === before.owner && r.to === actor)
  ) {
    expected.set(before.owner, "member");
    expected.set(actor, "owner");
  }
  if (operation === "setWorkspaceMemberRole" && subject && actor === before.owner) {
    const [id, role] = z
      .tuple([z.string(), z.enum(["member", "guest"])])
      .parse(JSON.parse(subject));
    if (expected.has(id)) expected.set(id, role);
    if (role === "guest") paused.delete(id);
  }
  if (operation === "removeWorkspaceMember" && subject && actor === before.owner)
    expected.delete(subject);
  if ((operation === "leaveWorkspace" || operation === "purge") && actor) expected.delete(actor);
  if (operation === "approveAccessRequest" && subject) {
    const [id, role] = z
      .tuple([z.string(), z.enum(["member", "guest"])])
      .parse(JSON.parse(subject));
    const request = before.pending.find((r) => r.id === id);
    if (request) expected.set(request.accountId, role);
  }
  if (
    operation === "joinWithLark" &&
    actor &&
    before.verification?.autoJoin &&
    !expected.has(actor)
  )
    expected.set(actor, "member");
  if (operation === "joinByInviteLink" && actor && before.link?.enabled && !expected.has(actor))
    expected.set(actor, before.link.role);
  if (operation === "acceptInvitation" && actor && !expected.has(actor)) {
    const accepted = before.invitations.find((r) => !next.invitations.some((i) => i.id === r.id));
    if (accepted) expected.set(actor, accepted.role);
  }
  return (
    expected.size === next.members.length &&
    next.members.every(
      (m) => expected.get(m.accountId) === m.role && paused.has(m.accountId) === Boolean(m.paused),
    )
  );
}
