/**
 * `fieldShellVariants` - single source of truth for input "well" styling.
 *
 * Outlined recessed well: a darker background than the panel + persistent 1px border + neutral focus border (not a blue focus ring).
 * Colors come exclusively from the three `--input-well*` slots rather than reusing `--secondary`, `--line-input`, or `--line-focus`.
 */
import { cva, type VariantProps } from "class-variance-authority";

export const fieldShellVariants = cva(
  [
    "box-border flex w-full min-w-0 items-center overflow-hidden border border-line-well bg-fill-regular transition-colors",
    "focus-within:border-line-well-focus",
    "data-[invalid=true]:border-danger data-[invalid=true]:focus-within:border-danger",
    "data-[disabled=true]:cursor-not-allowed data-[disabled=true]:opacity-50",
  ],
  {
    variants: {
      /** Height presets: `sm` compact inline (26px); `md` standard field (36px); `lg` roomy field (44px). */
      size: {
        sm: "h-6.5 rounded-capsule",
        md: "h-9 rounded-capsule",
        lg: "h-11 rounded-capsule",
      },
      /** Horizontal density: `compact` for tight two-column cells; `unit` leaves space on the right for a unit selector. */
      density: {
        default: "gap-2 px-3",
        compact: "gap-1 px-2",
        unit: "gap-[5px] py-0 pr-1.5 pl-3",
      },
    },
    defaultVariants: {
      size: "md",
      density: "default",
    },
  },
);

export type FieldShellVariants = VariantProps<typeof fieldShellVariants>;

/**
 * Floating-label filled well: borderless, 48px tall, brightens on focus; label and value stack inside the well.
 */
export const FLOATING_FIELD_SHELL_CLASS = [
  "bg-fill-regular focus-within:bg-fill-strong box-border flex h-12 w-full min-w-0 cursor-text items-center gap-2 overflow-hidden rounded-capsule px-3 transition-colors",
  "data-[invalid=true]:ring-danger data-[invalid=true]:ring-1 data-[invalid=true]:ring-inset",
  "data-[disabled=true]:cursor-not-allowed data-[disabled=true]:opacity-50",
].join(" ");

export const FLOATING_FIELD_LABEL_CLASS =
  "text-fg-muted absolute top-1/2 left-0 origin-left -translate-y-1/2 scale-100 text-label leading-4.5 font-medium whitespace-nowrap transition-transform duration-180 ease-[cubic-bezier(0.22,0.7,0.24,1)]";
export const FLOATING_FIELD_LABEL_UP_CLASS = "translate-y-[calc(-50%-10.5px)] scale-[0.9167]";
export const FLOATING_FIELD_INPUT_CLASS =
  "absolute inset-x-0 bottom-[9px] h-4 w-full min-w-0 border-none bg-transparent font-mono text-body-lg leading-4 font-semibold outline-none";

/** Shared typography for in-well suffix triggers (unit dropdowns). */
export const FIELD_SUFFIX_TRIGGER_CLASS =
  "text-fg flex shrink-0 items-center gap-1 text-label outline-none disabled:cursor-not-allowed disabled:opacity-50";
