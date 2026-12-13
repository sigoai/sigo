// StoreKit upgrade purchase seam for IOSWorkspaceJoin `upgrade` state (ADR-0046, ADR-0052).
// App Store In-App Purchase billing is out of scope for SIGO-580; until StoreKit product configuration
// and receipt verification ship, this default adapter reports `unavailable` honestly while allowing
// tests and future StoreKit integration to complete purchase -> return -> one-tap join.

export type UpgradePurchaseOutcome =
  | { readonly kind: "purchased" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "failed"; readonly message: string };

export type PurchaseUpgrade = () => Promise<UpgradePurchaseOutcome>;

export function purchasePlanUpgrade(): Promise<UpgradePurchaseOutcome> {
  return Promise.resolve({ kind: "unavailable" });
}

export const purchaseWorkspaceJoinUpgrade: PurchaseUpgrade = purchasePlanUpgrade;
