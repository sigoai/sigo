// Palette memory/favorites persistence helpers and scope encoding
// built directly on `@sigo/commands` (`SIGO-1057`).
import {
  addFavorite,
  emptyFavorites,
  emptyPaletteMemory,
  isFavorite,
  itemOwner,
  itemRefKey,
  itemScope,
  parseFavorites,
  parsePaletteMemory,
  recordVisit,
  removeFavorite,
  type Favorites,
  type ItemRef,
  type PaletteMemory,
  type ScopeStack,
} from "@sigo/commands";
import type {
  Favorites as NativeFavorites,
  PaletteMemory as NativePaletteMemory,
} from "sigo-native";

export const LOCAL_ACCOUNT_ID = "local";
export const LOCAL_ENVIRONMENT_ID = "local";
export const LOCAL_CORE_ID = "local";

export const allowAllOwners = () => true;

export function currentTimestampMs(): number {
  return Date.now();
}

export function loadPaletteMemory(
  rawJson: string | PaletteMemory | NativePaletteMemory,
): PaletteMemory {
  if (typeof rawJson !== "string")
    return rawJson.version === 1 && rawJson.accountId === LOCAL_ACCOUNT_ID
      ? { ...rawJson, version: 1 }
      : emptyPaletteMemory(LOCAL_ACCOUNT_ID);
  if (!rawJson) return emptyPaletteMemory(LOCAL_ACCOUNT_ID);
  return parsePaletteMemory(rawJson, LOCAL_ACCOUNT_ID);
}

export function loadPaletteFavorites(rawJson: string | Favorites | NativeFavorites): Favorites {
  if (typeof rawJson !== "string")
    return rawJson.version === 1 && rawJson.accountId === LOCAL_ACCOUNT_ID
      ? { ...rawJson, version: 1 }
      : emptyFavorites(LOCAL_ACCOUNT_ID);
  if (!rawJson) return emptyFavorites(LOCAL_ACCOUNT_ID);
  return parseFavorites(rawJson, LOCAL_ACCOUNT_ID);
}

export function recordPaletteVisit(
  memory: PaletteMemory,
  ref: ItemRef,
  now: number,
): PaletteMemory {
  return recordVisit(memory, { itemId: itemRefKey(ref), owner: itemOwner(ref) }, now);
}

export function togglePaletteFavorite(favorites: Favorites, ref: ItemRef): Favorites {
  const itemId = itemRefKey(ref);
  if (isFavorite(favorites, itemId, { isOwnerAuthorized: allowAllOwners })) {
    return removeFavorite(favorites, itemId);
  }
  return addFavorite(favorites, { itemId, owner: itemOwner(ref) });
}

export function isItemFavorited(favorites: Favorites, ref: ItemRef): boolean {
  return isFavorite(favorites, itemRefKey(ref), { isOwnerAuthorized: allowAllOwners });
}

export function decodeInitialScope(scopeName: string, coreId = LOCAL_CORE_ID): ScopeStack {
  if (scopeName === "spaces") return [itemScope("space")];
  if (scopeName === "commands") return [itemScope("command")];
  if (scopeName.startsWith("inside:")) {
    const spaceId = scopeName.slice("inside:".length);
    if (spaceId) {
      return [
        {
          kind: "inside",
          container: {
            kind: "space",
            environmentId: LOCAL_ENVIRONMENT_ID,
            coreId: coreId || LOCAL_CORE_ID,
            spaceId,
          },
        },
      ];
    }
  }
  return [];
}

export function encodeScopeStack(stack: ScopeStack): string[] {
  return stack.map((scope) => {
    if (scope.kind === "items") {
      return scope.itemKind === "space" ? "spaces" : "commands";
    }
    const id =
      scope.container.kind === "space" ? scope.container.spaceId : itemRefKey(scope.container);
    return `inside:${id}`;
  });
}

export interface PaletteModifiers {
  readonly control: boolean;
  readonly platform: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

export function isCtrlOnly(modifiers: PaletteModifiers): boolean {
  return modifiers.control && !modifiers.platform && !modifiers.alt && !modifiers.shift;
}

export function isCmdOnly(modifiers: PaletteModifiers): boolean {
  return modifiers.platform && !modifiers.control && !modifiers.alt && !modifiers.shift;
}

export function buildEscapePalettePress() {
  return {
    key: "Escape",
    composing: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
  } as const;
}
