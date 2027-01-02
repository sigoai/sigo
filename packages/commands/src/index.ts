// Public entry of @sigo/commands (ADR-0065). SIGO-735 adds the Command registry model; SIGO-747 adds matching, ranking, Palette memory, and Favorites.
export const COMMANDS_PACKAGE = "@sigo/commands" as const;
export * from "./page-address.ts";

export { ITEM_KINDS, itemRefKey, type ItemKind, type ItemRef, type ItemRefOf } from "./item-ref.ts";
export type {
  AnyCommand,
  Availability,
  Command,
  CommandPlatform,
  DefaultBindings,
  ExecutionContext,
} from "./command.ts";
export {
  createCommandRegistry,
  runCommand,
  type CommandRegistry,
  type RunOutcome,
} from "./registry.ts";
export type {
  PaletteFallbackMatch,
  PaletteItem,
  PaletteItemAccessories,
  PaletteItemLabel,
  Scope,
} from "./palette-item.ts";

// SIGO-747: matching, ranking, Palette memory, and Favorites (pure, React-free).
export {
  compareMatches,
  compareMatchTiers,
  MATCH_TIERS,
  matchItem,
  matchText,
  normalizeQuery,
  prepareQuery,
  type ItemMatch,
  type LabelMatch,
  type MatchableItem,
  type MatchField,
  type MatchResult,
  type MatchTier,
  type PreparedQuery,
  type TextMatchTier,
  type WordMatch,
} from "./matching.ts";
export {
  characterStartFrom,
  characterStartUpTo,
  findInLongText,
  foldText,
  hasEveryWord,
  hasWord,
  isPlainText,
  locateWords,
  type LongText,
  longText,
  longTextHasWord,
  type SearchWords,
  searchWords,
  type TextRange,
} from "./words.ts";
export {
  authorizeOwners,
  itemOwner,
  ownerKey,
  type IsOwnerAuthorized,
  type OwnerAuthorization,
  type OwnerKey,
  type PaletteOwner,
} from "./owner.ts";
export {
  chosenItemId,
  decayedScore,
  emptyPaletteMemory,
  forgetUnauthorized,
  PALETTE_MEMORY_CHOICE_LIMIT,
  PALETTE_MEMORY_HALF_LIFE_MS,
  PALETTE_MEMORY_VISIT_LIMIT,
  parsePaletteMemory,
  recentVisits,
  recordChoice,
  recordVisit,
  serializePaletteMemory,
  visitScore,
  visitScores,
  type MemoryChoiceInput,
  type MemoryItemRef,
  type MemoryReadOptions,
  type PaletteChoice,
  type PaletteMemory,
  type PaletteVisit,
} from "./palette-memory.ts";
export {
  PALETTE_STATUS_BOOST,
  rankItems,
  type PaletteItemStatus,
  type RankableItem,
  type RankedItem,
  type RankOptions,
} from "./ranking.ts";
export {
  addFavorite,
  emptyFavorites,
  favoritesSchema,
  forgetUnauthorizedFavorites,
  isFavorite,
  listFavorites,
  parseFavorites,
  removeFavorite,
  serializeFavorites,
  type Favorite,
  type Favorites,
  type FavoritesReadOptions,
} from "./favorites.ts";
export { compareIds } from "./stored-value.ts";

// SIGO-736: one Results list ranked across kinds.
export {
  FILTERED_COMPUTER_BOOST,
  itemKindLabel,
  matchedLabels,
  PALETTE_ROWS_PER_KIND,
  rankPaletteItems,
  type MatchedLabel,
  type PaletteResult,
  type PaletteResultsOptions,
} from "./palette-results.ts";

// SIGO-740: Scopes (the back stack) and the palette key grammar.
export {
  currentScope,
  itemScope,
  itemsInScope,
  popScope,
  pushScope,
  ROOT_SCOPE_KEY,
  scopeByName,
  scopeKey,
  scopeLabel,
  scopePlaceholder,
  splitScopePrefix,
  type ScopeStack,
} from "./scope.ts";
export {
  escapeHint,
  resolvePaletteKey,
  type PaletteKeyAction,
  type PaletteKeyPress,
  type PaletteKeyState,
} from "./palette-keys.ts";

// SIGO-738: empty palette groups (Recent, Needs you, Favorites).
export {
  PALETTE_HOME_GROUP_LIMIT,
  paletteHome,
  type PaletteHome,
  type PaletteHomeGroup,
  type PaletteHomeGroupLabel,
  type PaletteHomeOptions,
} from "./palette-home.ts";

// SIGO-741: item action panel and the shared alternate-open check.
export { alternateOpenAction, itemActions, type ItemAction } from "./item-actions.ts";

// SIGO-748: Spaces Scope order and the macOS Desktop quick switch.
export {
  orderSpacesScope,
  spacesScopePreselected,
  type SpacesScopeOptions,
} from "./spaces-scope.ts";
export {
  advanceQuickSwitch,
  QUICK_SWITCH_IDLE,
  stepQuickSwitch,
  type QuickSwitchEffect,
  type QuickSwitchEvent,
  type QuickSwitchPhase,
  type QuickSwitchStep,
} from "./quick-switch.ts";

// SIGO-742: local and remote sources join one list; selection holds by full item reference.
export {
  mergePaletteItems,
  paletteSelection,
  type PaletteSelectionInput,
} from "./palette-sources.ts";

// SIGO-743: rows inside a container Scope, grouped by section (a Space's tabs).
export {
  paletteSections,
  type PaletteSection,
  type PaletteSectionGroup,
} from "./palette-sections.ts";

// Presentation of the shortcut-backed Workbench Commands (SIGO-737).
export {
  bindingScopeLabel,
  desktopMenuOf,
  rightPanelCommandTitle,
  SHORTCUT_COMMAND_COPY,
  sidebarCommandTitle,
  type ActiveRightRailProfile,
  type RightPanelSurface,
  type RightRailProfile,
} from "./shortcut-command-copy.ts";
