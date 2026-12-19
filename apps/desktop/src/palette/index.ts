export { CommandPaletteOverlay } from "./CommandPaletteOverlay.tsx";
export type { CommandPaletteOverlayProps } from "./CommandPaletteOverlay.tsx";
export { PaletteActionsOverlay } from "./PaletteActionsOverlay.tsx";
export type { PaletteActionsOverlayProps } from "./PaletteActionsOverlay.tsx";
export { buildFallbackPaletteProjection } from "./palette-fallback.ts";
export {
  actionsForPaletteRow,
  advanceQuickSwitch,
  buildPaletteQueryRequestJson,
  currentTimestampMs,
  decodeInitialScope,
  encodeScopeStack,
  filterPaletteActions,
  flatRowsFromProjection,
  flattenPaletteGroups,
  isItemFavorited,
  itemRefForPaletteRow,
  itemRefKey,
  loadPaletteFavorites,
  loadPaletteMemory,
  parsePaletteQueryResult,
  popScope,
  pushScope,
  QUICK_SWITCH_IDLE,
  recordPaletteVisit,
  resolvePaletteKey,
  serializeFavorites,
  serializePaletteMemory,
  stepQuickSwitch,
  togglePaletteFavorite,
} from "./palette-model.ts";
export type {
  Favorites,
  ItemRef,
  PaletteMemory,
  QuickSwitchPhase,
  Scope,
  ScopeStack,
} from "./palette-model.ts";
export { DESK_PALETTE_VIEWS, paletteQueryResultSchema } from "./palette-types.ts";
export type {
  DeskPaletteViewId,
  PaletteActionRowVm,
  PaletteListEntry,
  PaletteQueryResultVm,
  PaletteResultGroupVm,
  PaletteResultRowVm,
  PaletteRowLeadVm,
  PaletteScopeChipVm,
  PaletteTextSpanVm,
} from "./palette-types.ts";
