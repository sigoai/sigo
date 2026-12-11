import type {
  WorkspaceCollaborator,
  WorkspaceInvitation,
  WorkspaceInviteRole,
  WorkspaceMember,
} from "@sigo/workspaces/contract";

import { invitationExpiryLabel, type EmailChip } from "./workspace-invitations.ts";
import { orderMembers } from "./workspace-members.ts";

// Pure logic for the Workspace topbar avatar stack and Share popover (board DeskWorkspaceShare, decision 0105, SIGO-587):
// avatar stack truncation (4 + +N), collaborator suggestion filtering, optimistic/failed pending invitation rows,
// and 6-row collapse with `Show all N`.

export const SHARE_AVATAR_STACK_LIMIT = 4;
export const SHARE_PEOPLE_COLLAPSE_LIMIT = 6;
const MAX_SUGGESTIONS = 6;

export interface ShareAvatarStack {
  readonly visible: readonly WorkspaceMember[];
  readonly overflow: number;
  readonly total: number;
}

/** Up to 4 ordered members (Owner first, then you, then by name) plus overflow count for `+N`. */
export function buildAvatarStack(
  members: readonly WorkspaceMember[],
  limit: number = SHARE_AVATAR_STACK_LIMIT,
): ShareAvatarStack {
  const ordered = orderMembers(members);
  return {
    visible: ordered.slice(0, limit),
    overflow: Math.max(0, ordered.length - limit),
    total: ordered.length,
  };
}

/**
 * Collaborators matching the typed query who are neither already in the Workspace nor already added as chips.
 * Returns empty when the query is blank so suggestions only open while typing (decision 0105).
 */
export function filterCollaboratorSuggestions(
  collaborators: readonly WorkspaceCollaborator[],
  members: readonly WorkspaceMember[],
  chips: readonly EmailChip[],
  query: string,
): WorkspaceCollaborator[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];

  const memberIds = new Set(members.map((member) => member.accountId));
  const excludedEmails = new Set<string>(chips.map((chip) => chip.normalized));
  for (const member of members) {
    if (member.email) excludedEmails.add(member.email.toLocaleLowerCase());
  }

  const matched: WorkspaceCollaborator[] = [];
  for (const collaborator of collaborators) {
    if (memberIds.has(collaborator.accountId)) continue;
    if (excludedEmails.has(collaborator.email.toLocaleLowerCase())) continue;
    if (
      collaborator.name.toLocaleLowerCase().includes(needle) ||
      collaborator.email.toLocaleLowerCase().includes(needle)
    ) {
      matched.push(collaborator);
      if (matched.length >= MAX_SUGGESTIONS) break;
    }
  }
  return matched;
}

export interface PendingShareInvite {
  readonly id: string;
  readonly email: string;
  readonly role: WorkspaceInviteRole;
  readonly sub: string;
  readonly fresh: boolean;
  readonly failed?: boolean;
  readonly errorMessage?: string;
  readonly invitation?: WorkspaceInvitation;
}

export type SharePersonRow =
  | { readonly kind: "member"; readonly key: string; readonly member: WorkspaceMember }
  | { readonly kind: "pending"; readonly key: string; readonly pending: PendingShareInvite };

/**
 * Subtitle for a pending invitation row in the Share popover (decision 0105):
 * `Invited · needs to upgrade to join` when over join quota, otherwise `Invited · expires in 6 days`.
 */
export function shareInvitationSubLabel(
  expiresAt: number,
  now: number,
  needsUpgrade?: boolean,
): string {
  if (needsUpgrade) return "Invited · needs to upgrade to join";
  return `Invited · ${invitationExpiryLabel(expiresAt, now).toLocaleLowerCase()}`;
}

/**
 * Builds the `People with access` row list for the Share popover (decision 0105):
 * Owner first, then freshly invited / failed rows (tinted until the popover closes), then other active members
 * (`you` first, then alphabetical), then older pending invitations.
 */
export function buildSharePeopleRows({
  members,
  invitations,
  optimistic = [],
  failed = [],
  freshEmails,
  now,
}: {
  readonly members: readonly WorkspaceMember[];
  readonly invitations: readonly WorkspaceInvitation[];
  readonly optimistic?: readonly { readonly email: string; readonly role: WorkspaceInviteRole }[];
  readonly failed?: readonly {
    readonly email: string;
    readonly role: WorkspaceInviteRole;
    readonly message: string;
  }[];
  readonly freshEmails?: ReadonlySet<string>;
  readonly now: number;
}): SharePersonRow[] {
  const orderedMembers = orderMembers(members);
  const owner = orderedMembers.find((member) => member.role === "owner");
  const restMembers = orderedMembers.filter((member) => member.role !== "owner");

  const rows: SharePersonRow[] = [];
  if (owner) {
    rows.push({ kind: "member", key: `member:${owner.accountId}`, member: owner });
  }

  const failedByEmail = new Map(failed.map((item) => [item.email.toLocaleLowerCase(), item]));
  const invitationsByEmail = new Map(
    invitations.map((invitation) => [invitation.email.toLocaleLowerCase(), invitation]),
  );

  // Freshly sent / optimistic / failed rows sit directly under Owner so the inviter sees immediate confirmation.
  const placedEmails = new Set<string>();

  for (const item of failed) {
    const email = item.email.toLocaleLowerCase();
    if (placedEmails.has(email)) continue;
    placedEmails.add(email);
    const serverInvitation = invitationsByEmail.get(email);
    rows.push({
      kind: "pending",
      key: `failed:${email}`,
      pending: {
        id: serverInvitation?.id ?? `failed:${email}`,
        email: item.email,
        role: item.role,
        sub: item.message,
        fresh: true,
        failed: true,
        errorMessage: item.message,
        ...(serverInvitation && { invitation: serverInvitation }),
      },
    });
  }

  for (const item of optimistic) {
    const email = item.email.toLocaleLowerCase();
    if (placedEmails.has(email)) continue;
    placedEmails.add(email);
    const serverInvitation = invitationsByEmail.get(email);
    rows.push({
      kind: "pending",
      key: `pending:${email}`,
      pending: {
        id: serverInvitation?.id ?? `optimistic:${email}`,
        email: item.email,
        role: item.role,
        sub: serverInvitation
          ? shareInvitationSubLabel(serverInvitation.expiresAt, now, serverInvitation.needsUpgrade)
          : "Invited · expires in 7 days",
        fresh: true,
        ...(serverInvitation && { invitation: serverInvitation }),
      },
    });
  }

  if (freshEmails && freshEmails.size > 0) {
    for (const invitation of invitations) {
      const email = invitation.email.toLocaleLowerCase();
      if (!freshEmails.has(email) || placedEmails.has(email)) continue;
      placedEmails.add(email);
      rows.push({
        kind: "pending",
        key: `pending:${invitation.id}`,
        pending: {
          id: invitation.id,
          email: invitation.email,
          role: invitation.role,
          sub: shareInvitationSubLabel(invitation.expiresAt, now, invitation.needsUpgrade),
          fresh: true,
          invitation,
        },
      });
    }
  }

  for (const member of restMembers) {
    rows.push({ kind: "member", key: `member:${member.accountId}`, member });
  }

  for (const invitation of invitations) {
    const email = invitation.email.toLocaleLowerCase();
    if (placedEmails.has(email) || failedByEmail.has(email)) continue;
    placedEmails.add(email);
    rows.push({
      kind: "pending",
      key: `pending:${invitation.id}`,
      pending: {
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        sub: shareInvitationSubLabel(invitation.expiresAt, now, invitation.needsUpgrade),
        fresh: false,
        invitation,
      },
    });
  }

  return rows;
}
