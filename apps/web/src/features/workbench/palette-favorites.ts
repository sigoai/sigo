import {
  addFavorite,
  emptyFavorites,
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
import { createPersistedStore, type PersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { z } from "zod";

import { useBrowserAccountSession } from "../account/account-session.ts";
import { useAccountScope } from "../account/account-transport.ts";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

// Command palette Favorites (ADR-0065, SIGO-741): device-local, one ordered set per Service origin and account,
// each entry carrying its owner (Environment, Workspace, or account) so reads can filter by current authorization.
// Sign-out clears the Service's sets; Environment revocation and Workspace departure drop the owner's entries.

export const PALETTE_FAVORITES_STORAGE_PREFIX = "sigo:palette-favorites:v1:";

/** Whose Favorites: the Service origin (`local` without one) and the signed-in account (`local` when signed out). */
export interface PaletteAccount {
  readonly origin: string;
  readonly accountId: string;
}

const LOCAL = "local";

function originPrefix(origin: string): string {
  return `${PALETTE_FAVORITES_STORAGE_PREFIX}${encodeURIComponent(origin)}:`;
}

export function paletteFavoritesKey({ origin, accountId }: PaletteAccount): string {
  return `${originPrefix(origin)}${encodeURIComponent(accountId)}`;
}

// Values come only from the pure `@sigo/commands` Favorites functions; parsing on read does the validation.
const favoritesValue: z.ZodType<Favorites> = z.custom<Favorites>(
  (value) => typeof value === "object" && value !== null,
);

const stores = new Map<string, PersistedStore<Favorites>>();

function favoritesStore(account: PaletteAccount): PersistedStore<Favorites> {
  const name = paletteFavoritesKey(account);
  const existing = stores.get(name);
  if (existing) return existing;
  const store = createPersistedStore({
    // Inline template so the storage inventory can read the documented `sigo:palette-favorites:v1:*` prefix.
    key: {
      name: `sigo:palette-favorites:v1:${encodeURIComponent(account.origin)}:${encodeURIComponent(account.accountId)}`,
      medium: "localStorage",
      retention: "service",
    },
    schema: favoritesValue,
    storage: localPreferenceStorage,
    defaultValue: emptyFavorites(account.accountId),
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

function storedKeys(prefix: string): string[] {
  const keys: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

function forgetOwner(key: string, owner: OwnerKey): void {
  const raw = localStorage.getItem(key);
  const accountId = decodeURIComponent(key.slice(key.lastIndexOf(":") + 1));
  const favorites = parseFavorites(raw, accountId);
  const kept = favorites.items.filter((entry) => entry.owner !== owner);
  if (kept.length === favorites.items.length) return;
  localStorage.setItem(key, serializeFavorites({ ...favorites, items: kept }));
}

/**
 * Best-effort physical cleanup; reads are filtered by current authorization regardless. Sign-out or Service switch
 * removes every Favorites set under the origin; revocation and Workspace departure drop that owner's entries.
 */
export function forgetPaletteFavorites(scope: PaletteFavoritesScope): void {
  try {
    const keys = storedKeys(originPrefix(scope.origin));
    if (scope.kind === "service") for (const key of keys) localStorage.removeItem(key);
    else {
      const owner: OwnerKey =
        scope.kind === "environment"
          ? `environment:${scope.environmentId}`
          : `workspace:${scope.workspaceId}`;
      for (const key of keys) forgetOwner(key, owner);
    }
  } catch {
    // Storage unavailable; read-time authorization filtering still hides these Favorites.
  }
  for (const [name, store] of stores)
    if (name.startsWith(originPrefix(scope.origin))) store.rehydrate();
}

/** The account whose Favorites (and Palette memory) this Workbench reads. */
export function usePaletteAccount(): PaletteAccount {
  const { host, service } = useAccountScope();
  const desktop = useDesktopAccount();
  const browser = useBrowserAccountSession(host ? undefined : service);
  const origin = service?.origin ?? LOCAL;
  if (host) {
    const state = desktop.data;
    return {
      origin,
      accountId: state?.kind === "signed_in" ? `email:${state.account.email}` : LOCAL,
    };
  }
  return { origin, accountId: browser.data?.user.id ?? LOCAL };
}

/**
 * Read interface for the empty palette's Favorites group (SIGO-738) and the action panel: this account's stored
 * Favorites (filter with `listFavorites` and the current authorization), a membership check, and a toggle.
 */
export function usePaletteFavorites(): {
  readonly favorites: Favorites;
  readonly isFavorite: (ref: ItemRef) => boolean;
  readonly toggle: (ref: ItemRef) => boolean;
} {
  const account = usePaletteAccount();
  const favorites = useStore(favoritesStore(account), (value) => value);
  return {
    favorites,
    isFavorite: (ref) => isFavorite(favorites, itemRefKey(ref), { isOwnerAuthorized: () => true }),
    toggle: (ref) => togglePaletteFavorite(account, ref),
  };
}
