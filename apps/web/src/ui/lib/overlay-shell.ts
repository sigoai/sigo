import { cva, type VariantProps } from "class-variance-authority";

/**
 * Shared surface and geometry source of truth for overlays
 * (popover / dropdown / context-menu / menubar / navigation-menu / hover-card / command),
 * avoiding duplicated radius, padding, and border rules per component.
 *
 * Surface uses `--surface-popover`, darker than page cards; elevation relies on `shadow-overlay` and the `--line-overlay` hairline.
 * The overlay root locally rebinds `--line` so nested row states (`bg-fill-strong` / `border-line`) follow automatically.
 */
export const overlayContentVariants = cva(
  [
    "z-(--z-overlay) border border-line-overlay bg-surface-popover text-fg-on-popover shadow-overlay outline-hidden",
    "[--line:var(--line-overlay-divider)]",
  ],
  {
    variants: {
      /**
       * - `menu` (default): menu container, `rounded-card`, 4px inside (decision 0166);
       * - `panel`: overlay with a header, `rounded-card`, `p-4`;
       * - `bare`: overlay wrapping a self-managed layout subsystem (command palette, search results) that owns its own padding.
       */
      variant: {
        menu: "rounded-card p-1",
        panel: "rounded-card p-4",
        bare: "rounded-card p-0",
      },
    },
    defaultVariants: {
      variant: "menu",
    },
  },
);

export type OverlayContentVariants = VariantProps<typeof overlayContentVariants>;

/** Shared enter/exit animation classes for overlays; each Radix primitive supplies its own transform-origin variable. */
export const OVERLAY_ANIMATION_CLASS = [
  "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
  "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
  "data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2",
  "data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2",
].join(" ");

/**
 * The one menu row (decision 0166): 28px, 8px either side and between, 13/18 regular text in the popover colour,
 * a 14px `fg-muted` icon in a 16px slot. Rows with a second line grow past 28px.
 */
export const OVERLAY_ITEM_BASE_CLASS = [
  "rounded-inner relative flex min-h-7 cursor-pointer items-center gap-2 px-2",
  "text-body font-normal outline-hidden select-none",
  "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5 [&>svg:not([class*='size-'])]:mx-px",
  "[&_svg:not([class*='text-'])]:text-fg-muted",
].join(" ");

/**
 * Hover and keyboard cursor only fill the row; selection is a check, never a weight or colour change.
 * A row that can't be used stays in `fg-disabled` (Radix sets `aria-disabled`; feature rows that stay focusable set it themselves).
 * `destructive` is only for actions that can't be undone.
 */
export const OVERLAY_ITEM_CLASS = [
  OVERLAY_ITEM_BASE_CLASS,
  "focus:bg-fill-strong data-[inset]:pl-8",
  "data-[disabled]:pointer-events-none aria-disabled:cursor-default aria-disabled:text-fg-disabled aria-disabled:[&_svg:not([class*='text-'])]:text-fg-disabled",
  "data-[variant=destructive]:text-danger data-[variant=destructive]:*:[svg]:text-danger!",
].join(" ");

/** Trailing checkmark for single-select rows: positioned at right-2 with persistent pr-8 so row width does not jump on selection. */
export const OVERLAY_CHECK_ITEM_CLASS = "pr-8";
export const OVERLAY_CHECK_SLOT_CLASS =
  "pointer-events-none absolute right-2 flex size-4 items-center justify-center";
export const OVERLAY_CHECK_ICON_CLASS = "size-3.5 text-current";

/** Row with a leading indicator (checkbox / radio): the indicator takes the 16px icon slot at left-2. */
export const OVERLAY_INDICATOR_ITEM_CLASS = [OVERLAY_ITEM_CLASS, "pl-8"].join(" ");
export const OVERLAY_INDICATOR_SLOT_CLASS =
  "pointer-events-none absolute left-2 flex size-4 items-center justify-center";

/** Submenu trigger: the open submenu keeps its trigger filled; its chevron is 12px `fg-subtle`. */
export const OVERLAY_SUB_TRIGGER_CLASS = [
  OVERLAY_ITEM_CLASS,
  "data-[state=open]:bg-fill-strong",
].join(" ");
export const OVERLAY_SUB_CHEVRON_CLASS = "ml-auto size-3 text-fg-subtle";

/** Note on the right of a row (shortcut, scope, or why the row can't be used): 12px `fg-subtle`. */
export const OVERLAY_SHORTCUT_CLASS = "ml-auto pl-4 text-label text-fg-subtle";

/** Divider inside overlays: negative margin offsets `menu` padding; keep in sync if padding changes. */
export const OVERLAY_SEPARATOR_CLASS = "bg-line -mx-1 my-1 h-px";

/** Footer inside menus (decision 0166): a fact about the object under a separator, not an action; wraps and is never focused. */
export const OVERLAY_FOOTER_CLASS =
  "px-2 pt-1 pb-1.5 text-label text-fg-subtle [overflow-wrap:anywhere]";

/** Group label inside overlays: 11/16 weight 500 `fg-subtle`, 6px above and 2px below, aligned with row text. */
export const OVERLAY_LABEL_CLASS =
  "px-2 pt-1.5 pb-0.5 text-caption font-medium text-fg-subtle data-[inset]:pl-8";
