// Favorites (ADR-0065): an ordered, device-local set of Palette items per account, isolated by item owner.

import { z } from "zod";

import type { IsOwnerAuthorized, OwnerKey } from "./owner.ts";
import { parseStoredJson } from "./stored-value.ts";

export interface Favorite {
  readonly itemId: string;
  readonly owner: OwnerKey;
}

export interface Favorites {
  readonly version: 1;
  readonly accountId: string;
  /** In the order the user added them. */
  readonly items: readonly Favorite[];
}

/** Stored Favorites of one account. */
export const favoritesSchema: z.ZodType<Favorites> = z.object({
  version: z.literal(1),
  accountId: z.string(),
  items: z.array(z.object({ itemId: z.string(), owner: z.string() })),
});

export interface FavoritesReadOptions {
  readonly isOwnerAuthorized: IsOwnerAuthorized;
}

export function emptyFavorites(accountId: string): Favorites {
  return { version: 1, accountId, items: [] };
}

/** Appends an item; adding an existing Favorite keeps its position. */
export function addFavorite(
  favorites: Favorites,
  favorite: { readonly itemId: string; readonly owner: OwnerKey },
): Favorites {
  if (favorites.items.some((entry) => entry.itemId === favorite.itemId)) return favorites;
  return {
    ...favorites,
    items: [...favorites.items, { itemId: favorite.itemId, owner: favorite.owner }],
  };
}

export function removeFavorite(favorites: Favorites, itemId: string): Favorites {
  return { ...favorites, items: favorites.items.filter((entry) => entry.itemId !== itemId) };
}

/** Authorized Favorites in user order. Filtering on read is authoritative. */
export function listFavorites(
  favorites: Favorites,
  options: FavoritesReadOptions,
): readonly Favorite[] {
  return favorites.items.filter((entry) => options.isOwnerAuthorized(entry.owner));
}

export function isFavorite(
  favorites: Favorites,
  itemId: string,
  options: FavoritesReadOptions,
): boolean {
  return favorites.items.some(
    (entry) => entry.itemId === itemId && options.isOwnerAuthorized(entry.owner),
  );
}

/** Best-effort physical cleanup after revocation, membership removal, or reconciliation on start. */
export function forgetUnauthorizedFavorites(
  favorites: Favorites,
  isOwnerAuthorized: IsOwnerAuthorized,
): Favorites {
  return { ...favorites, items: favorites.items.filter((entry) => isOwnerAuthorized(entry.owner)) };
}

export function serializeFavorites(favorites: Favorites): string {
  return JSON.stringify(favorites);
}

/** Parses stored Favorites for `accountId`; malformed data or another account's Favorites yields an empty set. */
export function parseFavorites(raw: string | null, accountId: string): Favorites {
  const parsed = favoritesSchema.safeParse(parseStoredJson(raw));
  if (!parsed.success || parsed.data.accountId !== accountId) return emptyFavorites(accountId);
  return parsed.data;
}
