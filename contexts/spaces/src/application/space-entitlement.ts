import type { SpaceInviteRole } from "../contract.ts";

// SpaceEntitlement port (ADR-0045, ADR-0036, ADR-0052): Space writes, Space ownership, and member joins ask it first.
// The official Service and self-hosting both inject `alwaysAllowSpaceEntitlement` until subscriptions ship.

/** Free plan limits (ADR-0052): at most 1 live owned Space and 1 joined non-owned Member Space; Guests are unlimited. */
export const FREE_PLAN_MAX_OWNED_SPACES = 1;
export const FREE_PLAN_MAX_JOINED_MEMBER_SPACES = 1;

export type SpacePlanTier = "free" | "pro" | "max";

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

/**
 * Plan-based `SpaceEntitlement` (ADR-0052):
 * - Free: at most 1 live owned Space (`canOwnSpace`), at most 1 joined non-owned Member Space (`canJoin`); Guests unlimited.
 * - Pro and Max: unlimited owned and joined Spaces.
 */
export function createPlanSpaceEntitlement(
  resolvePlan: (accountId: string) => SpacePlanTier | Promise<SpacePlanTier>,
): SpaceEntitlement {
  return {
    allowsWrites: () => Promise.resolve(true),
    async canOwnSpace(accountId, currentOwnedCount) {
      const plan = await resolvePlan(accountId);
      if (plan !== "free") return true;
      return currentOwnedCount < FREE_PLAN_MAX_OWNED_SPACES;
    },
    async canJoin(accountId, role, currentJoinedCount) {
      if (role === "guest") return true;
      const plan = await resolvePlan(accountId);
      if (plan !== "free") return true;
      return currentJoinedCount < FREE_PLAN_MAX_JOINED_MEMBER_SPACES;
    },
  };
}

export const freePlanSpaceEntitlement: SpaceEntitlement = createPlanSpaceEntitlement(() => "free");
export const proPlanSpaceEntitlement: SpaceEntitlement = createPlanSpaceEntitlement(() => "pro");
export const maxPlanSpaceEntitlement: SpaceEntitlement = createPlanSpaceEntitlement(() => "max");
