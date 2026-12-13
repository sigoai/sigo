import type { WorkspaceMember } from "../contract.ts";

// Result shapes for atomic Workspace membership writes.

export type RemoveMemberResult =
  | { readonly ok: true; readonly removed: boolean }
  | {
      readonly ok: false;
      readonly reason:
        | "not_found"
        | "owner_only"
        | "guest_read_only"
        | "owner_cannot_leave"
        | "invalid_reassign_target"
        | "account_deleting";
    };

export type LeaveWorkspaceResult =
  | { readonly ok: true; readonly left: boolean }
  | {
      readonly ok: false;
      readonly reason: "not_found" | "owner_cannot_leave" | "account_deleting";
    };

export type SetMemberRoleResult =
  | { readonly ok: true; readonly member: WorkspaceMember }
  | {
      readonly ok: false;
      readonly reason:
        | "not_found"
        | "owner_only"
        | "guest_read_only"
        | "owner_role_immutable"
        | "join_limit_reached"
        | "account_deleting";
    };
