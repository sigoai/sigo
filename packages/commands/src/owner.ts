import type { ItemRef } from "./item-ref.ts";

// Ownership keys that isolate Palette memory and Favorites per Environment, Workspace, or account (ADR-0065).

/** Who a Palette item belongs to; authorization to that owner gates whether its memory and Favorites are readable. */
export type PaletteOwner =
  | { readonly kind: "environment"; readonly environmentId: string }
  | { readonly kind: "workspace"; readonly workspaceId: string }
  | { readonly kind: "account" }
  | { readonly kind: "explainer-account"; readonly accountId: string };

/** Serialized PaletteOwner, e.g. `environment:<id>`, `workspace:<id>`, or `account`. */
export type OwnerKey = string;

/** Read-time authorization check. Filtering on read is authoritative; physical cleanup is best effort. */
export type IsOwnerAuthorized = (owner: OwnerKey) => boolean;

export function ownerKey(owner: PaletteOwner): OwnerKey {
  switch (owner.kind) {
    case "environment":
      return `environment:${owner.environmentId}`;
    case "workspace":
      return `workspace:${owner.workspaceId}`;
    case "explainer-account":
      return `explainer-account:${owner.accountId}`;
    case "account":
      return "account";
  }
}

/** Current authorization a device holds: Environments it has Access to and Workspaces the account belongs to. */
export interface OwnerAuthorization {
  readonly environmentIds: readonly string[];
  readonly workspaceIds: readonly string[];
  readonly explainerAccountId?: string | undefined;
}

/**
 * Read-time authorization predicate built from current Access and Workspace membership (ADR-0065).
 * Account-level items (Commands, settings pages) belong to whoever is using the device and stay authorized.
 */
export function authorizeOwners(authorization: OwnerAuthorization): IsOwnerAuthorized {
  const allowed = new Set<OwnerKey>([
    ownerKey({ kind: "account" }),
    ...authorization.environmentIds.map((environmentId) =>
      ownerKey({ kind: "environment", environmentId }),
    ),
    ...authorization.workspaceIds.map((workspaceId) =>
      ownerKey({ kind: "workspace", workspaceId }),
    ),
  ]);
  if (authorization.explainerAccountId) {
    allowed.add(
      ownerKey({ kind: "explainer-account", accountId: authorization.explainerAccountId }),
    );
  }
  return (owner) => allowed.has(owner);
}

/** Owner of the item a reference points to: Environment items, Workspace items, or account-level items. */
export function itemOwner(ref: ItemRef): OwnerKey {
  switch (ref.kind) {
    case "space":
    case "terminal":
    case "bot":
    case "bot-conversation":
    case "computer":
      return ownerKey({ kind: "environment", environmentId: ref.environmentId });
    case "task":
    case "label":
    case "task-view":
    case "project":
    case "workspace":
    case "document":
      return ownerKey({ kind: "workspace", workspaceId: ref.workspaceId });
    case "explainer":
      return ownerKey({ kind: "explainer-account", accountId: ref.accountId });
    case "settings-page":
    case "command":
      return ownerKey({ kind: "account" });
  }
}
