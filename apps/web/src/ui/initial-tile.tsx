import { initialTileTone, type InitialTileTone } from "@sigo/design-tokens";
import type * as React from "react";

import { cn } from "./lib/utils.ts";

// Four tones: green / cyan / pink / amber. Blue is reserved for "In progress" and is not used on tiles.
const TONE = {
  1: "bg-tile-1 text-fg-on-tile-1",
  2: "bg-tile-2 text-fg-on-tile-2",
  3: "bg-tile-3 text-fg-on-tile-3",
  4: "bg-tile-4 text-fg-on-tile-4",
} satisfies Record<InitialTileTone, string>;

const SIZE = {
  default: "size-5.5 text-label",
  sm: "size-5 text-caption",
  xs: "size-4 text-caption",
} as const;

interface InitialTileProps extends Omit<React.ComponentProps<"span">, "children"> {
  name: string;
  tone?: InitialTileTone;
  /** `default` (22px) for sidebar Space rows; `sm` (20px) for compact headers; `xs` (16px) for Inbox Space rows. */
  size?: keyof typeof SIZE;
}

/** Space initial tile: square with `tile` radius, purely decorative (name is shown in adjacent text). */
function InitialTile({
  name,
  tone = initialTileTone(name),
  size = "default",
  className,
  ...props
}: InitialTileProps) {
  const [initial = ""] = name.trim();
  return (
    <span
      data-slot="initial-tile"
      data-tone={tone}
      aria-hidden="true"
      className={cn(
        "grid flex-none place-items-center rounded-tile leading-none font-bold",
        SIZE[size],
        TONE[tone],
        className,
      )}
      {...props}
    >
      {initial.toUpperCase()}
    </span>
  );
}

export { InitialTile };
export type { InitialTileProps };
