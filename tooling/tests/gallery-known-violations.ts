import type { GalleryId, GalleryTheme } from "../../apps/web/src/gallery/catalog.ts";

/**
 * Known axe violations in Component Gallery (SIGO-136 deviations): pre-existing component or token
 * issues tracked here without blocking unrelated work. Each entry bounds the page, rule, theme,
 * and max node count; remove entries once fixed.
 */
export interface KnownViolation {
  readonly entry: GalleryId;
  readonly rule: string;
  readonly themes: readonly GalleryTheme[];
  readonly nodes: number;
  readonly reason: string;
}

const both = ["light", "dark"] as const;
const light = ["light"] as const;

export const KNOWN_VIOLATIONS: readonly KnownViolation[] = [
  {
    entry: "badge",
    rule: "color-contrast",
    themes: light,
    nodes: 9,
    reason:
      "Light colored badges use status text over /20 tint (contrast 3.5–4.3, below 4.5; token issue)",
  },
  {
    entry: "card",
    rule: "color-contrast",
    themes: light,
    nodes: 1,
    reason: "Green badge in CardAction, same as badge",
  },
  {
    entry: "page-header",
    rule: "color-contrast",
    themes: light,
    nodes: 1,
    reason: "Green badge in toolbar, same as badge",
  },
  {
    entry: "alert",
    rule: "color-contrast",
    themes: light,
    nodes: 2,
    reason:
      "destructive / destructive-banner description uses danger text on card or danger/10 surface (4.1–4.3; token)",
  },
  {
    entry: "access-tokens",
    rule: "color-contrast",
    themes: light,
    nodes: 1,
    reason:
      "Expires in N days uses status-attention text on fill-regular (4.27, board DeskAccessTokens; same token pair as number-field)",
  },
  {
    entry: "chat-tool-row",
    rule: "color-contrast",
    themes: light,
    nodes: 1,
    reason:
      "Edit row's removed count uses danger text on the expanded row's fill-hover (4.46; token, as alert)",
  },
  {
    entry: "number-field",
    rule: "color-contrast",
    themes: light,
    nodes: 1,
    reason: "Error state value uses danger text on fill-regular surface (4.27; token)",
  },
  {
    entry: "request-card",
    rule: "color-contrast",
    themes: light,
    nodes: 3,
    reason:
      'Light "Waiting for reply · N min" uses status-attention on status-attention-dim (4.45, just under 4.5; token, SIGO-142)',
  },
  {
    entry: "chat-thread",
    rule: "color-contrast",
    themes: light,
    nodes: 2,
    reason: "Same as request-card: request card wait label inside ChatThread",
  },
  {
    entry: "pane-card-chat",
    rule: "color-contrast",
    themes: light,
    nodes: 2,
    reason: "Same as request-card: request card wait label inside PaneCard chat view",
  },
  {
    entry: "number-field",
    rule: "target-size",
    themes: both,
    nodes: 6,
    reason: "NumberField clear button is ~9×15px, smaller than 24px (component)",
  },
  {
    entry: "sidebar",
    rule: "target-size",
    themes: both,
    nodes: 1,
    reason: "SidebarMenuAction is ~19px, smaller than 24px (component, shadcn size)",
  },
  {
    entry: "calendar",
    rule: "label-content-name-mismatch",
    themes: both,
    nodes: 70,
    reason:
      "react-day-picker day buttons use full date as aria-label while visible text is day number (library)",
  },
  {
    entry: "date-picker-open",
    rule: "label-content-name-mismatch",
    themes: both,
    nodes: 35,
    reason: "Same as calendar: react-day-picker day buttons in open DatePicker",
  },
  {
    entry: "command",
    rule: "aria-required-children",
    themes: both,
    nodes: 2,
    reason:
      "cmdk places role=separator inside listbox and leaves listbox empty on no results (library)",
  },
  {
    entry: "navigation-menu",
    rule: "aria-hidden-focus",
    themes: both,
    nodes: 1,
    reason: "Radix NavigationMenu focus proxy span carries aria-hidden and tabindex=0 (library)",
  },
  {
    entry: "select-open",
    rule: "aria-hidden-focus",
    themes: both,
    nodes: 1,
    reason: "Radix Select sets aria-hidden on #root while buttons remain focusable (library)",
  },
  {
    entry: "flat-select-open",
    rule: "aria-hidden-focus",
    themes: both,
    nodes: 1,
    reason: "Same as select-open",
  },
  {
    entry: "scroll-area",
    rule: "scrollable-region-focusable",
    themes: both,
    nodes: 2,
    reason:
      "ScrollArea viewport is not focusable when content has no focusable elements (component)",
  },
];
