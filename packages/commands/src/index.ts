// Public entry of @sigo/commands (ADR-0065). SIGO-735 adds the Command registry model; SIGO-747 adds matching, ranking, Palette memory, and Favorites.
export const COMMANDS_PACKAGE = "@sigo/commands" as const;

// SIGO-747: matching, ranking, Palette memory, and Favorites (pure, React-free).
export {
  compareMatchTiers,
  MATCH_TIERS,
  matchItem,
  matchText,
  normalizeQuery,
  type ItemMatch,
  type MatchableItem,
  type MatchField,
  type MatchResult,
  type MatchTier,
} from "./matching.ts";
export { ownerKey, type IsOwnerAuthorized, type OwnerKey, type PaletteOwner } from "./owner.ts";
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
