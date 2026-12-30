import type { WorkspaceEntitlement } from "../application/workspace-entitlement.ts";
import type { WorkspaceInviteRole } from "../contract.ts";
import type { MemberProfiles, MemberProfilesByEmails } from "./member-store.ts";

// Delivery ports, dependencies, and refusal shapes for Workspace email invitations.

export interface InvitationEmailDeliveryInput {
  readonly to: string;
  readonly workspaceName: string;
  readonly inviterName: string;
  readonly role: WorkspaceInviteRole;
  readonly token: string;
  readonly initiatorAccountId: string;
}

export type InvitationEmailDeliveryStatus = "sent" | "skipped" | "rate_limited" | "failed";

export type SendInvitationEmail = (
  input: InvitationEmailDeliveryInput,
) => Promise<InvitationEmailDeliveryStatus>;

export interface WorkspaceInvitationPushInput {
  readonly recipientAccountId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly inviterName: string;
  readonly role: WorkspaceInviteRole;
  readonly invitationId: string;
}

export type SendWorkspaceInvitationPush = (input: WorkspaceInvitationPushInput) => Promise<void>;

export interface InvitationStoreDeps {
  readonly memberProfiles: MemberProfiles;
  readonly memberProfilesByEmails?: MemberProfilesByEmails | undefined;
  readonly sendInvitationEmail: SendInvitationEmail;
  readonly notifyInvitationPush?: SendWorkspaceInvitationPush | undefined;
  readonly entitlement: WorkspaceEntitlement;
}

export type InvitationStoreRefusal = {
  readonly ok: false;
  readonly reason:
    | "not_found"
    | "owner_only"
    | "guest_read_only"
    | "member_limit_reached"
    | "join_limit_reached"
    | "invitation_expired"
    | "invitation_revoked"
    | "invitation_already_accepted"
    | "invitation_rate_limited"
    | "invitation_delivery_failed"
    | "account_deleting";
};
