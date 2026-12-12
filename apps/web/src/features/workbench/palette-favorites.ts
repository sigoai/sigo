import {
  addFavorite,
  emptyFavorites,
  favoritesSchema,
  isFavorite,
  itemOwner,
  itemRefKey,
  parseFavorites,
  removeFavorite,
  serializeFavorites,
  type Favorites,
  type ItemRef,
  type OwnerKey,
} from "@sigo/commands";
import { createPersistedStore, createStore, type PersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";
import {
  paletteAccountKey,
  paletteOriginKey,
  usePaletteAccount,
  type PaletteAccount,
} from "./palette-account.ts";

// Command palette Favorites (ADR-0065, SIGO-741): device-local, one ordered set per Service origin and account
// (`PaletteAccount`, shared with Palette memory), each entry carrying its owner (Environment, Workspace, or account) so
// reads can filter by current authorization. Sign-out clears the Service's sets; Environment revocation and Workspace
// departure drop the owner's entries.

export const PALETTE_FAVORITES_STORAGE_PREFIX = "sigo:palette-favorites:v1:";

/** Account ids keyed by a raw Desktop email before ids were hashed; such keys are dropped, never read. */
const RAW_EMAIL_ACCOUNT = /^email:.*@/u;

const stores = new Map<string, PersistedStore<Favorites>>();

function favoritesStore(account: PaletteAccount): PersistedStore<Favorites> {
  // Inline template so the storage inventory can read the documented `sigo:palette-favorites:v1:*` prefix.
  const name = `sigo:palette-favorites:v1:${paletteAccountKey(account)}`;
  const existing = stores.get(name);
  if (existing) return existing;
  const store = createPersistedStore({
    key: { name, medium: "localStorage", retention: "service" },
    schema: favoritesSchema,
    storage: localPreferenceStorage,
    defaultValue: emptyFavorites(account.accountId),
    // Another account's Favorites stored under this key read as empty.
    decode: (raw) => parseFavorites(raw, account.accountId),
    encode: serializeFavorites,
  });
  stores.set(name, store);
  return store;
}

/** Stored Favorites of `account`, unfiltered; filter with `listFavorites` and the current authorization. */
export function readPaletteFavorites(account: PaletteAccount): Favorites {
  const store = favoritesStore(account);
  store.rehydrate();
  return store.getState();
}

/** Adds `ref` to Favorites, or removes it when present; persists at once. Returns whether it is now a Favorite. */
export function togglePaletteFavorite(account: PaletteAccount, ref: ItemRef): boolean {
  const store = favoritesStore(account);
  store.rehydrate();
  const itemId = itemRefKey(ref);
  const current = store.getState();
  const present = current.items.some((entry) => entry.itemId === itemId);
  const next = present
    ? removeFavorite(current, itemId)
    : addFavorite(current, { itemId, owner: itemOwner(ref) });
  try {
    store.setState(next);
  } catch {
    // Storage rejected the write (private mode or quota); keep the previous Favorites.
    return present;
  }
  return !present;
}

export type PaletteFavoritesScope =
  | { readonly kind: "service"; readonly origin: string }
  | { readonly kind: "environment"; readonly origin: string; readonly environmentId: string }
  | { readonly kind: "workspace"; readonly origin: string; readonly workspaceId: string };

/** Accounts of `origin` with stored Favorites; the persisted store cannot list keys, so this reads storage keys. */
function storedAccounts(origin: string): PaletteAccount[] {
  const prefix = PALETTE_FAVORITES_STORAGE_PREFIX + paletteOriginKey(origin);
  const accounts: PaletteAccount[] = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix))
        accounts.push({ origin, accountId: decodeURIComponent(key.slice(prefix.length)) });
    }
  } catch {
    // Storage that cannot be listed has nothing to clean up.
  }
  return accounts;
}

function bestEffort(write: () => void): void {
  try {
    write();
  } catch {
    // Storage unavailable; read-time authorization filtering still hides these Favorites.
  }
}

/**
 * Best-effort physical cleanup; reads are filtered by current authorization regardless. Sign-out or Service switch
 * removes every Favorites set under the origin; revocation and Workspace departure drop that owner's entries.
 */
export function forgetPaletteFavorites(scope: PaletteFavoritesScope): void {
  const owner: OwnerKey | undefined =
    scope.kind === "environment"
      ? `environment:${scope.environmentId}`
      : scope.kind === "workspace"
        ? `workspace:${scope.workspaceId}`
        : undefined;
  for (const account of storedAccounts(scope.origin)) {
    const store = favoritesStore(account);
    store.rehydrate();
    if (owner === undefined) {
      bestEffort(() => store.clear());
      continue;
    }
    const { items } = store.getState();
    const kept = items.filter((entry) => entry.owner !== owner);
    if (kept.length !== items.length)
      bestEffort(() => store.update((favorites) => ({ ...favorites, items: kept })));
  }
}

/** Drops Favorites stored under a raw Desktop email (before account ids were hashed); they are never read again. */
export function forgetRawEmailPaletteFavorites(origin: string): void {
  for (const account of storedAccounts(origin))
    if (RAW_EMAIL_ACCOUNT.test(account.accountId))
      bestEffort(() => favoritesStore(account).clear());
}

const NO_FAVORITES = createStore(() => emptyFavorites(""));

/**
 * Read interface for the empty palette's Favorites group (SIGO-738) and the action panel: this account's stored
 * Favorites (filter with `listFavorites` and the current authorization), a membership check, and a toggle. While the
 * account is still loading there are no Favorites and toggling does nothing.
 */
export function usePaletteFavorites(): {
  readonly favorites: Favorites;
  readonly isFavorite: (ref: ItemRef) => boolean;
  readonly toggle: (ref: ItemRef) => boolean;
} {
  const account = usePaletteAccount();
  const favorites = useStore(account ? favoritesStore(account) : NO_FAVORITES, (value) => value);
  return {
    favorites,
    isFavorite: (ref) => isFavorite(favorites, itemRefKey(ref), { isOwnerAuthorized: () => true }),
    toggle: (ref) => (account ? togglePaletteFavorite(account, ref) : false),
  };
}
