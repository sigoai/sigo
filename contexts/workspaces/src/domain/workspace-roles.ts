// Workspace role rules (ADR-0052): what Owners, Members, and Guests may change. Authorization stays "is an active member of
// this Workspace, with this role"; every Workspace write asks `roleRefusal` before it touches anything.

import type { WorkspaceRole } from "../contract.ts";

/** Why a write was refused for the requester's role. */
export type WorkspaceRoleRefusal = "owner_only" | "guest_read_only";

/**
 * Why `role` may not perform a write that needs at least `required`, or undefined when it may. Guests are refused every
 * write with their own reason, so the client can say why instead of pointing them at the Owner.
 */
export function roleRefusal(
  role: WorkspaceRole,
  required: "owner" | "member",
): WorkspaceRoleRefusal | undefined {
  if (role === "guest") return "guest_read_only";
  if (required === "owner" && role !== "owner") return "owner_only";
  return undefined;
}

/** True when `role` may invite people: the Owner always, Members while `Members can invite` is on, Guests never. */
export function roleCanInvite(role: WorkspaceRole, membersCanInvite: boolean): boolean {
  return role === "owner" || (role === "member" && membersCanInvite);
}
