import { PROVIDER_MARK_GLYPHS, type AddProviderMarkId } from "@sigo/model-access/headless";

import { cn } from "../../../ui/index.ts";

export interface ProviderMarkIconProps {
  readonly markId: AddProviderMarkId;
  readonly className?: string;
}

/** Bare monochrome provider mark SVG without a tile background (used in quick-pick chips). */
export function ProviderMarkIcon({ markId, className }: ProviderMarkIconProps) {
  const glyph = PROVIDER_MARK_GLYPHS[markId];
  return (
    <svg
      viewBox={glyph.viewBox}
      fill="currentColor"
      aria-hidden="true"
      className={cn("size-3.5 flex-none", className)}
    >
      <path fillRule="evenodd" d={glyph.path} />
    </svg>
  );
}

export interface ProviderMarkTileProps {
  readonly markId: AddProviderMarkId;
  readonly label: string;
  readonly size?: "default" | "sm";
  /** Mark as decorative when adjacent text inside the same interactive control already names the provider. */
  readonly decorative?: boolean;
  readonly className?: string;
}

/** Monochrome provider mark on a neutral `--fill-strong` tile (Decision 0132). */
export function ProviderMarkTile({
  markId,
  label,
  size = "default",
  decorative = false,
  className,
}: ProviderMarkTileProps) {
  return (
    <span
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
      className={cn(
        "grid flex-none place-items-center rounded-tile bg-fill-strong text-fg",
        size === "sm" ? "size-7" : "size-8",
        className,
      )}
    >
      <ProviderMarkIcon markId={markId} className={size === "sm" ? "size-3.5" : "size-4"} />
    </span>
  );
}
