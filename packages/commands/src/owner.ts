// Ownership keys that isolate Palette memory and Favorites per Environment, Workspace, or account (ADR-0065).

/** Who a Palette item belongs to; authorization to that owner gates whether its memory and Favorites are readable. */
export type PaletteOwner =
  | { readonly kind: "environment"; readonly environmentId: string }
  | { readonly kind: "workspace"; readonly workspaceId: string }
  | { readonly kind: "account" };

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
    case "account":
      return "account";
  }
}
