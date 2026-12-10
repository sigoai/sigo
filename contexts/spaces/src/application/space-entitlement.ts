import type { SpaceInviteRole } from "../contract.ts";

// SpaceEntitlement port (ADR-0045, ADR-0036, ADR-0052): Space writes and member joins ask it first.
// The official Service and self-hosting both inject the always-allow implementation until subscriptions exist.

export interface SpaceEntitlement {
  /** True when the Account may create or change Spaces. */
  allowsWrites(accountId: string): Promise<boolean>;
  /**
   * True when the Account may own another live Space (creating, restoring, or accepting an ownership transfer)
   * given its current count of live owned Spaces (ADR-0052). Omitting this hook defaults to allowing ownership.
   */
  canOwnSpace?(accountId: string, currentOwnedCount: number): Promise<boolean>;
  /**
   * True when the Account may join another Space with `role` given its current count of joined non-owned Member
   * Spaces (ADR-0052). Guest memberships are never limited; omitting this hook defaults to allowing joins.
   */
  canJoin?(accountId: string, role: SpaceInviteRole, currentJoinedCount: number): Promise<boolean>;
}

export const alwaysAllowSpaceEntitlement: SpaceEntitlement = {
  allowsWrites: () => Promise.resolve(true),
  canOwnSpace: () => Promise.resolve(true),
  canJoin: () => Promise.resolve(true),
};
