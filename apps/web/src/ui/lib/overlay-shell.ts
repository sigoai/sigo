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
       * - `menu` (default): menu container, `rounded-card`, `p-1.5`, menu row `inner = card - 6` concentric;
       * - `panel`: overlay with a header, `rounded-card`, `p-4`;
       * - `bare`: overlay wrapping a self-managed layout subsystem (command palette, search results) that owns its own padding.
       */
      variant: {
        menu: "rounded-card p-1.5",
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

/** Base geometry for a row inside an overlay (radius, padding, font weight, icon alignment). */
export const OVERLAY_ITEM_BASE_CLASS = [
  "rounded-inner relative flex cursor-pointer items-center gap-1.5 px-2.5 py-1.5",
  "text-fg-muted text-body-lg font-medium outline-hidden select-none",
  "[&_svg:not([class*='text-'])]:text-fg-muted [&_svg]:pointer-events-none [&_svg]:shrink-0",
].join(" ");

/**
 * Selectable row: hover / keyboard cursor only brightens text; selected state uses weight 700 + `text-fill-primary` + trailing checkmark.
 * Keeping the two states distinct prevents adjacent rows from blending together.
 */
export const OVERLAY_ITEM_CLASS = [
  OVERLAY_ITEM_BASE_CLASS,
  "focus:bg-fill-strong focus:text-fg focus:[&_svg:not([class*='text-'])]:text-fg",
  "data-[selected]:text-fill-primary data-[selected]:font-bold",
  "data-[state=checked]:text-fill-primary data-[state=checked]:font-bold",
  "data-[disabled]:text-fg-muted data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
].join(" ");

/** Trailing checkmark for single-select rows: positioned at right-2 with persistent pr-8 so row width does not jump on selection. */
export const OVERLAY_CHECK_ITEM_CLASS = "pr-8";
export const OVERLAY_CHECK_SLOT_CLASS =
  "pointer-events-none absolute right-2 flex size-4 items-center justify-center";
export const OVERLAY_CHECK_ICON_CLASS = "size-4 text-current";

/** Row with leading indicator (checkbox): indicator is positioned at left-2 with pl-8 padding. */
export const OVERLAY_INDICATOR_ITEM_CLASS = [
  OVERLAY_ITEM_CLASS,
  "pr-2.5 pl-8 [&_svg:not([class*='size-'])]:size-4",
].join(" ");

/** Submenu trigger: expanded state highlights the active path rather than a selected item, so omit primary / 700. */
export const OVERLAY_SUB_TRIGGER_CLASS = [
  OVERLAY_ITEM_CLASS,
  "data-[state=open]:bg-fill-strong data-[state=open]:text-fg",
].join(" ");

/** Divider inside overlays: negative margin offsets `menu` padding; keep in sync if padding changes. */
export const OVERLAY_SEPARATOR_CLASS = "bg-line -mx-1.5 my-1 h-px";

/** Group label inside overlays: horizontal padding aligns with rows. */
export const OVERLAY_LABEL_CLASS = "px-2.5 py-1.5 data-[inset]:pl-8";
