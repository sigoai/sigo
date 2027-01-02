import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Register custom tokens from theme.css: twMerge only recognizes built-in Tailwind scales by default.
// - radius: unrecognized `rounded-inner` would not be overridden by a later `rounded-capsule`.
// - text: unrecognized `text-body` gets treated as a color class and stripped when merged with `text-fg-muted`.
// - spacing: layout tokens (`h-row` / `px-page-x`) must merge cleanly with numeric scales.
// Sync with theme.css is asserted by packages/design-tokens/src/tokens.test.ts.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      radius: ["panel", "card", "row", "inner", "bubble", "tile", "capsule"],
      text: [
        "caption",
        "label",
        "body",
        "body-lg",
        "body-xl",
        "title",
        "title-lg",
        "headline",
        "display-sm",
        "display",
        "display-lg",
        "verification-code",
      ],
      spacing: [
        "shell-gap",
        "page-x",
        "page-header-h",
        "section-gap",
        "panel-p",
        "row-dense",
        "row",
        "row-comfy",
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
