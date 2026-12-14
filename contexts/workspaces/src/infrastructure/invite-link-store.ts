// D1 reads and writes for reusable Workspace Invite links (ADR-0052, SIGO-588).
// At most one link exists per Workspace (`workspace_id` PK); only the SHA-256 `token_hash` is persisted in D1.
//
// Split by responsibility: shared types and Owner checks (invite-link-shared.ts), Owner controls
// (invite-link-owner-store.ts), and the public preview and join paths (invite-link-join-store.ts).

export {
  type BuildWorkspaceJoinUrl,
  type InviteLinkStoreDeps,
  type InviteLinkStoreRefusal,
} from "./invite-link-shared.ts";
export {
  getWorkspaceInviteLink,
  resetWorkspaceInviteLink,
  setWorkspaceInviteLink,
} from "./invite-link-owner-store.ts";
export { joinByInviteLink, previewInviteLink } from "./invite-link-join-store.ts";
