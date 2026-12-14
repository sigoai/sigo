// Public entrypoint of @sigo/terminal-view: the single terminal view implementation for Web and desktop (ADR-0013).
// Does not expose internal input element, pointer layer, or screen-reader layer.
export { ANSI_SLOTS, InvalidTerminalAppearance, wasmColor } from "./appearance.ts";
export type {
  AnsiSlot,
  CursorStyle,
  TerminalAppearance,
  TerminalAppearanceUpdate,
  TerminalTheme,
} from "./appearance.ts";
export { measureCell } from "./metrics.ts";
export { mountTerminalView } from "./view.ts";
export type {
  ExternalRendererLook,
  ExternalRendererOverlay,
  ExternalTerminalModel,
  ExternalTerminalRenderer,
  TerminalCell,
  TerminalModelColors,
  TerminalPrediction,
} from "./model.ts";
export type {
  TerminalFileAction,
  TerminalFileLink,
  TerminalHistoryScrollBlock,
  TerminalInput,
  TerminalKeyEvent,
  TerminalLegacyEdit,
  TerminalOptionKey,
  TerminalOptionMode,
  TerminalMouseEvent,
  TerminalPasteBlock,
  TerminalPasteFailure,
  TerminalPasteMode,
  TerminalRange,
  TerminalScroll,
  TerminalSearchOutcome,
  TerminalSearchState,
  TerminalView,
  TerminalViewEvents,
  TerminalViewHost,
  TerminalViewOptions,
  TerminalViewSearchOptions,
} from "./view-api.ts";
