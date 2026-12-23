// Palette item-action registry, memory/favorites persistence helpers, and scope encoding
// built directly on `@sigo/commands` (`SIGO-1057`).
import {
  addFavorite,
  createCommandRegistry,
  emptyFavorites,
  emptyPaletteMemory,
  isFavorite,
  itemActions,
  itemOwner,
  itemRefKey,
  itemScope,
  parseFavorites,
  parsePaletteMemory,
  recordVisit,
  removeFavorite,
  type CommandRegistry,
  type ExecutionContext,
  type Favorites,
  type ItemAction,
  type ItemRef,
  type PaletteItem,
  type PaletteMemory,
  type ScopeStack,
} from "@sigo/commands";

export const LOCAL_ACCOUNT_ID = "local";
export const LOCAL_ENVIRONMENT_ID = "local";
export const LOCAL_CORE_ID = "local";

export const allowAllOwners = () => true;

export function currentTimestampMs(): number {
  return Date.now();
}

export function loadPaletteMemory(rawJson: string): PaletteMemory {
  if (!rawJson) return emptyPaletteMemory(LOCAL_ACCOUNT_ID);
  return parsePaletteMemory(rawJson, LOCAL_ACCOUNT_ID);
}

export function loadPaletteFavorites(rawJson: string): Favorites {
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

interface PaletteActionContext extends ExecutionContext {
  readonly favorited: boolean;
}

function macBindings(...chords: string[]) {
  return { macos: chords, windows: [], linux: [] } as const;
}

function createDesktopItemActionRegistry(): CommandRegistry<PaletteActionContext> {
  return createCommandRegistry<PaletteActionContext>([
    {
      id: "space.open",
      title: "Open",
      subject: "space",
      defaultBindings: macBindings("Enter"),
      availability: () => ({ available: true }),
      run: () => undefined,
    },
    {
      id: "space.open-new-window",
      title: "Open in new window",
      subject: "space",
      defaultBindings: macBindings("Meta+Enter"),
      availability: () => ({ available: true }),
      run: () => undefined,
    },
    {
      id: "space.new-tab",
      title: "New terminal here",
      subject: "space",
      defaultBindings: macBindings("Meta+t"),
      availability: () => ({ available: true }),
      run: () => undefined,
    },
    {
      id: "space.favorite",
      title: "Add to Favorites",
      subject: "space",
      defaultBindings: macBindings("Meta+Shift+f"),
      label: (ctx) => (ctx.favorited ? "Remove from Favorites" : "Add to Favorites"),
      availability: () => ({ available: true }),
      run: () => undefined,
    },
    {
      id: "terminal.open",
      title: "Open",
      subject: "terminal",
      defaultBindings: macBindings("Enter"),
      availability: () => ({ available: true }),
      run: () => undefined,
    },
    {
      id: "terminal.favorite",
      title: "Add to Favorites",
      subject: "terminal",
      defaultBindings: macBindings("Meta+Shift+f"),
      label: (ctx) => (ctx.favorited ? "Remove from Favorites" : "Add to Favorites"),
      availability: () => ({ available: true }),
      run: () => undefined,
    },
    {
      id: "command.run",
      title: "Run command",
      subject: "command",
      defaultBindings: macBindings("Enter"),
      availability: () => ({ available: true }),
      run: () => undefined,
    },
    {
      id: "command.favorite",
      title: "Add to Favorites",
      subject: "command",
      defaultBindings: macBindings("Meta+Shift+f"),
      label: (ctx) => (ctx.favorited ? "Remove from Favorites" : "Add to Favorites"),
      availability: () => ({ available: true }),
      run: () => undefined,
    },
  ]);
}

const ITEM_ACTION_REGISTRY = createDesktopItemActionRegistry();

export function actionsForPaletteItem(
  item: PaletteItem,
  favorites: Favorites,
): readonly ItemAction[] {
  return itemActions(
    ITEM_ACTION_REGISTRY,
    { platform: "macos", favorited: isItemFavorited(favorites, item.ref) },
    item,
  );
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
