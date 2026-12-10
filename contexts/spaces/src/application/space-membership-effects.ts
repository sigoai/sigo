import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type { SpaceMemberImpact } from "../contract.ts";
import type { SpacesDatabase } from "../infrastructure/space-queries.ts";

// Transactional side-effects port for Space membership changes (ADR-0052): when a member leaves, is removed, or is
// demoted to Guest, other Space features (invitations, review requests, Space Bots/attempts, open Tasks) plug their
// D1 batch statements and impact counts in here so everything commits in the same D1 batch as `space_memberships`.

export interface MemberDepartingInput {
  readonly spaceId: string;
  readonly accountId: string;
  /** Account id receiving open Tasks on removal, or null when Tasks become ownerless (default and leave). */
  readonly reassignTasksTo: string | null;
  readonly now: number;
  /** SQL boolean predicate that holds only when the membership departure itself applies. */
  readonly guard: SQL<boolean>;
}

export interface MemberDemotedInput {
  readonly spaceId: string;
  readonly accountId: string;
  readonly now: number;
  /** SQL boolean predicate that holds only when the role change to Guest itself applies. */
  readonly guard: SQL<boolean>;
}

export interface SpaceMembershipEffects {
  /** Counts the consequences that currently apply to `accountId` in `spaceId`. */
  impact(db: SpacesDatabase, spaceId: string, accountId: string): Promise<SpaceMemberImpact>;
  /**
   * Statements executed in the same D1 batch before deleting `space_memberships`:
   * cancel review requests naming the member, revoke pending invitations they sent, remove their Bots and stop
   * in-progress attempts, and reassign or clear owner on their open Tasks.
   */
  onMemberDeparting(
    db: SpacesDatabase,
    input: MemberDepartingInput,
  ): readonly BatchItem<"sqlite">[];
  /**
   * Statements executed in the same D1 batch before updating role to `guest`:
   * remove the member's Bots from the Space and stop their in-progress attempts.
   */
  onMemberDemotedToGuest(
    db: SpacesDatabase,
    input: MemberDemotedInput,
  ): readonly BatchItem<"sqlite">[];
}

export const ZERO_MEMBER_IMPACT: SpaceMemberImpact = {
  openTasks: 0,
  bots: 0,
  inProgressAttempts: 0,
  reviewRequests: 0,
  pendingInvitations: 0,
};

/** Default implementation while Space invitations (SIGO-583), Tasks, Reviews, and Space Bots are not yet wired. */
export const noOpSpaceMembershipEffects: SpaceMembershipEffects = {
  impact: () => Promise.resolve(ZERO_MEMBER_IMPACT),
  onMemberDeparting: () => [],
  onMemberDemotedToGuest: () => [],
};
