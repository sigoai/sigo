import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type { WorkspaceMemberImpact } from "../contract.ts";
import type { WorkspacesDatabase } from "../infrastructure/workspace-queries.ts";

// Transactional side-effects port for Workspace membership changes (ADR-0052): when a member leaves, is removed, or is
// demoted to Guest, other Workspace features (invitations, review requests, Workspace Bots/attempts, open Tasks) plug their
// D1 batch statements and impact counts in here so everything commits in the same D1 batch as `workspace_memberships`.

export interface MemberDepartingInput {
  readonly workspaceId: string;
  readonly accountId: string;
  /** Account id receiving open Tasks on removal, or null when Tasks become ownerless (default and leave). */
  readonly reassignTasksTo: string | null;
  readonly now: number;
  /** SQL boolean predicate that holds only when the membership departure itself applies. */
  readonly guard: SQL<boolean>;
}

export interface MemberDemotedInput {
  readonly workspaceId: string;
  readonly accountId: string;
  readonly now: number;
  /** SQL boolean predicate that holds only when the role change to Guest itself applies. */
  readonly guard: SQL<boolean>;
}

export interface WorkspaceMembershipEffects {
  /** Counts the consequences that currently apply to `accountId` in `workspaceId`. */
  impact(
    db: WorkspacesDatabase,
    workspaceId: string,
    accountId: string,
  ): Promise<WorkspaceMemberImpact>;
  /**
   * Statements executed in the same D1 batch before deleting `workspace_memberships`:
   * cancel review requests naming the member, revoke pending invitations they sent, remove their Bots and stop
   * in-progress attempts, and reassign or clear owner on their open Tasks.
   */
  onMemberDeparting(
    db: WorkspacesDatabase,
    input: MemberDepartingInput,
  ): readonly BatchItem<"sqlite">[];
  /**
   * Statements executed in the same D1 batch before updating role to `guest`:
   * remove the member's Bots from the Workspace and stop their in-progress attempts.
   */
  onMemberDemotedToGuest(
    db: WorkspacesDatabase,
    input: MemberDemotedInput,
  ): readonly BatchItem<"sqlite">[];
}

export const ZERO_MEMBER_IMPACT: WorkspaceMemberImpact = {
  openTasks: 0,
  bots: 0,
  inProgressAttempts: 0,
  reviewRequests: 0,
  pendingInvitations: 0,
};

/** Default implementation while Workspace invitations (SIGO-583), Tasks, Reviews, and Workspace Bots are not yet wired. */
export const noOpWorkspaceMembershipEffects: WorkspaceMembershipEffects = {
  impact: () => Promise.resolve(ZERO_MEMBER_IMPACT),
  onMemberDeparting: () => [],
  onMemberDemotedToGuest: () => [],
};
