import type { WorkspaceInviteRole } from "../contract.ts";

// WorkspaceEntitlement port (ADR-0045, ADR-0036, ADR-0052): Workspace writes, Workspace ownership, and member joins ask it first.
// The official Service and self-hosting both inject `alwaysAllowWorkspaceEntitlement` until subscriptions ship.

/** Free plan limits (ADR-0052): at most 1 live owned Workspace and 1 joined non-owned Member Workspace; Guests are unlimited. */
export const FREE_PLAN_MAX_OWNED_WORKSPACES = 1;
export const FREE_PLAN_MAX_JOINED_MEMBER_WORKSPACES = 1;

export type WorkspacePlanTier = "free" | "pro" | "max";

export interface WorkspaceEntitlement {
  /** True when the Account may create or change Workspaces. */
  allowsWrites(accountId: string): Promise<boolean>;
  /**
   * True when the Account may own another live Workspace (creating, restoring, or accepting an ownership transfer)
   * given its current count of live owned Workspaces (ADR-0052). Omitting this hook defaults to allowing ownership.
   */
  canOwnWorkspace?(accountId: string, currentOwnedCount: number): Promise<boolean>;
  /**
   * True when the Account may join another Workspace with `role` given its current count of joined non-owned Member
   * Workspaces (ADR-0052). Guest memberships are never limited; omitting this hook defaults to allowing joins.
   */
  canJoin?(
    accountId: string,
    role: WorkspaceInviteRole,
    currentJoinedCount: number,
  ): Promise<boolean>;
}

export const alwaysAllowWorkspaceEntitlement: WorkspaceEntitlement = {
  allowsWrites: () => Promise.resolve(true),
  canOwnWorkspace: () => Promise.resolve(true),
  canJoin: () => Promise.resolve(true),
};

/**
 * Plan-based `WorkspaceEntitlement` (ADR-0052):
 * - Free: at most 1 live owned Workspace (`canOwnWorkspace`), at most 1 joined non-owned Member Workspace (`canJoin`); Guests unlimited.
 * - Pro and Max: unlimited owned and joined Workspaces.
 */
export function createPlanWorkspaceEntitlement(
  resolvePlan: (accountId: string) => WorkspacePlanTier | Promise<WorkspacePlanTier>,
): WorkspaceEntitlement {
  return {
    allowsWrites: () => Promise.resolve(true),
    async canOwnWorkspace(accountId, currentOwnedCount) {
      const plan = await resolvePlan(accountId);
      if (plan !== "free") return true;
      return currentOwnedCount < FREE_PLAN_MAX_OWNED_WORKSPACES;
    },
    async canJoin(accountId, role, currentJoinedCount) {
      if (role === "guest") return true;
      const plan = await resolvePlan(accountId);
      if (plan !== "free") return true;
      return currentJoinedCount < FREE_PLAN_MAX_JOINED_MEMBER_WORKSPACES;
    },
  };
}

export const freePlanWorkspaceEntitlement: WorkspaceEntitlement = createPlanWorkspaceEntitlement(
  () => "free",
);
export const proPlanWorkspaceEntitlement: WorkspaceEntitlement = createPlanWorkspaceEntitlement(
  () => "pro",
);
export const maxPlanWorkspaceEntitlement: WorkspaceEntitlement = createPlanWorkspaceEntitlement(
  () => "max",
);
