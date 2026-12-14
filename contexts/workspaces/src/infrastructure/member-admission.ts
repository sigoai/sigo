// Shared member admission operation (ADR-0052): every join path (email invitation, Invite link, Access request,
// transfer) converges here so idempotency, the per-person join quota check, the 200-member abuse cap, and the
// append-only `joined` membership event live in one place.
//
// Split by responsibility: shared shapes (member-admission-types.ts), quotas (member-quotas.ts), admission
// (admit-member.ts), and the atomic D1 batch (admission-batch.ts).

export type { AdmitMemberInput, AdmitMemberResult } from "./member-admission-types.ts";
export {
  checkCanJoinWorkspace,
  checkCanOwnWorkspace,
  countJoinedMemberWorkspaces,
  countOwnedWorkspaces,
  findJoinedMemberWorkspaceName,
} from "./member-quotas.ts";
export { admitMember } from "./admit-member.ts";
