// SpaceEntitlement port (ADR-0045, ADR-0036): every Space write (create, update, delete, restore) asks it first.
// The official Service and self-hosting both inject the always-allow implementation until subscriptions exist.

export interface SpaceEntitlement {
  /** True when the Account may create or change Spaces. */
  allowsWrites(accountId: string): Promise<boolean>;
}

export const alwaysAllowSpaceEntitlement: SpaceEntitlement = {
  allowsWrites: () => Promise.resolve(true),
};
