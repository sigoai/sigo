import { WORKSPACE_ERROR_CODES, type WorkspaceMember } from "@sigo/workspaces/contract";
import { workspaceErrorCode } from "@sigo/workspaces/headless";

// Pure view helpers for Workspace ownership transfer dialogs (board DeskWorkspaceTransfer, ADR-0046, ADR-0052).

/** Non-owner Workspace members ordered for the transfer recipient picker: eligible Members first, then disabled Guests. */
export function orderTransferCandidates(members: readonly WorkspaceMember[]): WorkspaceMember[] {
  return members
    .filter((member) => member.role !== "owner")
    .toSorted((left, right) => {
      const leftRank = left.role === "member" ? 0 : 1;
      const rightRank = right.role === "member" ? 0 : 1;
      return leftRank - rightRank || left.name.localeCompare(right.name);
    });
}

/** Formats the Member subtitle in `DeskWorkspaceTransfer`: `Member since Oct` (adding the year when different from `now`). */
export function memberSinceLabel(joinedAt: number, now: number): string {
  const date = new Date(joinedAt);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  const month = date.toLocaleDateString("en-US", {
    month: "short",
    ...(!sameYear && { year: "numeric" }),
  });
  return `Member since ${month}`;
}

/** Subtitle shown under each candidate in the transfer picker (Guests are disabled with the ADR-0052 explanation). */
export function transferCandidateSubtitle(member: WorkspaceMember, now: number): string {
  if (member.role === "guest") return "Guest · Guests can’t become the Owner";
  return memberSinceLabel(member.joinedAt, now);
}

/** Resolves the initial eligible recipient account id for the transfer picker. */
export function initialTransferTargetId(
  candidates: readonly WorkspaceMember[],
  preferredAccountId?: string,
): string | undefined {
  if (
    preferredAccountId &&
    candidates.some((member) => member.accountId === preferredAccountId && member.role === "member")
  ) {
    return preferredAccountId;
  }
  return candidates.find((member) => member.role === "member")?.accountId;
}

/** Body copy for the over-quota transfer screen (`DeskWorkspaceTransfer` follow-up state). */
export function transferPlanLimitBody(ownedWorkspaceCount: number): string {
  const unit = ownedWorkspaceCount === 1 ? "Workspace" : "Workspaces";
  return `You already own ${ownedWorkspaceCount} ${unit}, and Free owns 1. Upgrade first, or decline.`;
}

/** User-facing error message for accepting or declining a Workspace ownership transfer. */
export function transferResponseError(error: unknown, action: "accept" | "decline"): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.limitReached:
      return "Your plan does not have room to own another Workspace. Upgrade first, or decline.";
    case WORKSPACE_ERROR_CODES.keyTaken:
      return "You already use this Workspace’s key for another Workspace. Rename one of the keys before accepting.";
    case WORKSPACE_ERROR_CODES.transferNotPending:
    case WORKSPACE_ERROR_CODES.notFound:
      return "This transfer request is no longer active.";
    case WORKSPACE_ERROR_CODES.invalidTransferTarget:
      return "Only an active Member can become the Owner.";
    default:
      return action === "accept"
        ? "Could not accept ownership transfer. Try again."
        : "Could not decline ownership transfer. Try again.";
  }
}

export function isStaleTransferError(error: unknown): boolean {
  const code = workspaceErrorCode(error);
  return (
    code === WORKSPACE_ERROR_CODES.transferNotPending ||
    code === WORKSPACE_ERROR_CODES.notFound ||
    code === WORKSPACE_ERROR_CODES.invalidTransferTarget ||
    code === WORKSPACE_ERROR_CODES.limitReached
  );
}
