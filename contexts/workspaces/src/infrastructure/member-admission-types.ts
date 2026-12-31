import type { SQL } from "drizzle-orm";

import type { WorkspaceEntitlement } from "../application/workspace-entitlement.ts";
import type { Workspace, WorkspaceInviteRole, WorkspaceMemberVia } from "../contract.ts";

// Shared member admission shapes: what every join path passes in and the result the router maps.

export interface AdmitMemberInput {
  readonly workspaceId: string;
  readonly accountId: string;
  readonly role: WorkspaceInviteRole;
  readonly via: Exclude<WorkspaceMemberVia, "created">;
  readonly invitedBy: string | null;
  readonly now: number;
  readonly accountNotDeleting: SQL<boolean>;
  readonly entitlement: WorkspaceEntitlement;
  /** Optional pending invitation id to mark accepted in the same atomic D1 batch. */
  readonly claimInvitationId?: string;
  /** Optional pending Access request to approve in the same atomic D1 batch. */
  readonly claimAccessRequest?: {
    readonly id: string;
    readonly approverAccountId: string;
    readonly approverName: string;
  };
  /** Optional display name snapshot of the joining Account for informational inviter notifications. */
  readonly memberName?: string | undefined;
}

export type AdmitMemberResult =
  | { readonly ok: true; readonly workspace: Workspace; readonly alreadyMember: boolean }
  | {
      readonly ok: false;
      readonly reason:
        | "not_found"
        | "member_limit_reached"
        | "join_limit_reached"
        | "invitation_race"
        | "access_request_race"
        | "lark_verification_required"
        | "account_deleting";
    };
