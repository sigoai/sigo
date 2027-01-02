import type { GalleryId, GalleryTheme } from "../../apps/web/src/gallery/catalog.ts";

/**
 * Known axe violations in Component Gallery (SIGO-136 deviations): pre-existing component or token
 * issues tracked here without blocking unrelated work. Each entry bounds the page, rule, theme,
 * and max node count. `gallery.spec.ts` fails when an entry no longer fires for a listed theme, so
 * remove entries (or themes) once fixed.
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
    entry: "bot-message",
    rule: "color-contrast",
    themes: both,
    nodes: 2,
    reason:
      "A message that is edited steps back while its words stand in the field at full contrast (0277)",
  },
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
    entry: "number-field",
    rule: "color-contrast",
    themes: light,
    nodes: 1,
    reason: "Error state value uses danger text on fill-regular surface (4.27; token)",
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
    entry: "chat-composer-plus",
    rule: "aria-hidden-focus",
    themes: both,
    nodes: 1,
    reason: "Same as select-open: Radix DropdownMenu, which is modal like every menu here",
  },
  {
    entry: "chat-card",
    rule: "color-contrast",
    themes: both,
    nodes: 2,
    reason:
      "An agent's own screen: its blue as the computer resolves it (3.6-4.1), and fg-terminal-dim on the card in dark (4.39; token)",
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
