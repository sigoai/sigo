// Plan purchase seam for IOSPaywall and the IOSWorkspaceJoin `upgrade` state (ADR-0046, ADR-0052).
// A missing channel is a state of the build, not a purchase result: screens read `planPurchase` before
// they draw a buy button, so nobody can press one that cannot sell anything.

export type UpgradePurchaseOutcome =
  | { readonly kind: "purchased" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly message: string };

export type PurchaseUpgrade = () => Promise<UpgradePurchaseOutcome>;

/** The purchase channel of this build. Undefined until App Store products and receipt verification ship. */
export const planPurchase: PurchaseUpgrade | undefined = undefined;
