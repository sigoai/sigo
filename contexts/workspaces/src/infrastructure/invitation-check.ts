import type {
  CheckInvitationsInput,
  CheckInvitationsOutput,
  WorkspaceInviteRole,
} from "../contract.ts";
import { normalizeInvitationEmail } from "../domain/invitation-token.ts";
import { checkInviteAccess, emailSchema } from "./invitation-access.ts";
import type { InvitationStoreDeps, InvitationStoreRefusal } from "./invitation-store-types.ts";
import { checkCanJoinWorkspace } from "./member-admission.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

// Pre-flight entitlement check for invitee emails, so the Share popover can warn about upgrades before
// sending anything.

/**
 * Returns the subset of normalized emails whose existing Sigo Account is currently blocked by `entitlement.canJoin`
 * for `role`. Guests are never limited, and emails without an existing Account return false (new signups have 0
 * joined Workspaces).
 */
export async function findNeedsUpgradeEmails(
  db: WorkspacesDatabase,
  deps: Pick<InvitationStoreDeps, "memberProfilesByEmails" | "entitlement">,
  normalizedEmails: readonly string[],
  role: WorkspaceInviteRole,
): Promise<Set<string>> {
  const blocked = new Set<string>();
  if (
    role === "guest" ||
    normalizedEmails.length === 0 ||
    !deps.memberProfilesByEmails ||
    !deps.entitlement.canJoin
  ) {
    return blocked;
  }
  const matched = await deps.memberProfilesByEmails(normalizedEmails);
  if (matched.length === 0) return blocked;
  const checks = await Promise.all(
    matched.map(async (profile) => ({
      email: normalizeInvitationEmail(profile.email),
      canJoin: await checkCanJoinWorkspace(db, deps.entitlement, profile.id, role),
    })),
  );
  for (const check of checks) {
    if (!check.canJoin) blocked.add(check.email);
  }
  return blocked;
}

/**
 * Pre-checks whether invitee emails will need to upgrade to join as `role` (ADR-0052, decision 0105).
 * Available only to members who may invite on a live Workspace; never blocks sending an invitation.
 */
export async function checkInvitations(
  db: WorkspacesDatabase,
  deps: Pick<InvitationStoreDeps, "memberProfilesByEmails" | "entitlement">,
  accountId: string,
  input: CheckInvitationsInput,
): Promise<
  { readonly ok: true; readonly output: CheckInvitationsOutput } | InvitationStoreRefusal
> {
  const checked = await checkInviteAccess(db, accountId, input.id);
  if (!checked.ok) return checked;

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of input.emails) {
    const normalized = normalizeInvitationEmail(raw.trim());
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    unique.push(normalized);
  }
  const validEmails = unique.filter((email) => emailSchema.safeParse(email).success);
  const needsUpgrade = await findNeedsUpgradeEmails(db, deps, validEmails, input.role);
  return {
    ok: true,
    output: {
      results: unique.map((email) => ({
        email,
        needsUpgrade: needsUpgrade.has(email),
      })),
    },
  };
}
