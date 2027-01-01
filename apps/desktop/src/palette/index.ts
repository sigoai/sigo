export { CommandPaletteOverlay } from "./CommandPaletteOverlay.tsx";
export type { CommandPaletteOverlayProps } from "./CommandPaletteOverlay.tsx";
export { searchEverywhereFor } from "./palette-prefill.ts";
export { PaletteVisitRecorder } from "./PaletteVisitRecorder.tsx";
export { PaletteActionsOverlay } from "./PaletteActionsOverlay.tsx";
export type { PaletteActionsOverlayProps } from "./PaletteActionsOverlay.tsx";
export { buildFallbackPaletteProjection } from "./palette-fallback.ts";
export {
  advanceQuickSwitch,
  buildPaletteQueryRequest,
  currentTimestampMs,
  decodeInitialScope,
  encodeScopeStack,
  flatRowsFromProjection,
  flattenPaletteGroups,
  isItemFavorited,
  itemRefForPaletteRow,
  itemRefKey,
  loadPaletteFavorites,
  loadPaletteMemory,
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
export { actionsForPaletteRow, filterPaletteActions } from "./palette-row-actions.ts";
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
