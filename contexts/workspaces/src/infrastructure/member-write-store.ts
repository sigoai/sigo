// Atomic D1 writes for Workspace membership changes (ADR-0052): removal, leaving, and role changes.
// Every operation runs as a single `db.batch([...])` so membership rows, side-effect statements, and
// `workspace_member_events` apply together or not at all; none of these operations bump `workspaces.version`.
//
// Split by responsibility: result shapes (member-write-types.ts), SQL guards (member-write-guards.ts),
// departure (member-departure-store.ts), and role changes (member-role-store.ts).

export type {
  LeaveWorkspaceResult,
  RemoveMemberResult,
  SetMemberRoleResult,
} from "./member-write-types.ts";
export { leaveWorkspace, removeWorkspaceMember } from "./member-departure-store.ts";
export { setWorkspaceMemberRole } from "./member-role-store.ts";
