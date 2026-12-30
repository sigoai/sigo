import { mainMarkDots } from "@sigo/brand";
import type * as React from "react";

import { cn } from "./lib/utils.ts";

/** How much later a dot lights for each unit that it is away from the S (BrandHalftone board). */
const WAVE_SECONDS = 0.18;
const DOTS = mainMarkDots();

/**
 * The Sigo mark while nothing is known about the page to come (BrandHalftone board, "Loading / thinking"):
 * it lights from the S outward, rests, and dims. Decorative; whoever shows it says what is awaited.
 */
function LoadingMark({ className, ...props }: Omit<React.ComponentProps<"svg">, "children">) {
  return (
    <svg
      data-slot="loading-mark"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={cn("size-16 flex-none text-fg", className)}
      {...props}
    >
      {DOTS.map(({ x, y, r, distanceToS }) => (
        <circle
          key={`${x} ${y}`}
          cx={x}
          cy={y}
          r={r}
          className="loading-mark-dot"
          style={{ animationDelay: `${(distanceToS * WAVE_SECONDS).toFixed(2)}s` }}
        />
      ))}
    </svg>
  );
}

export { LoadingMark };
