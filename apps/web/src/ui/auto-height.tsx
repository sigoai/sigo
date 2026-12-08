import * as React from "react";

import { cn } from "./lib/utils.ts";

interface AutoHeightProps {
  readonly children: React.ReactNode;
  readonly className?: string;
}

/**
 * Smoothly transitions outer container height when child content height changes, instead of snapping in a single frame.
 *
 * ResizeObserver measures the inner element's true height and writes a numeric `height` on the outer box for CSS transition interpolation:
 * - On first measurement, the outer box changes from `auto` to px -- `auto` cannot be interpolated, so the first frame sets height directly without an entrance animation.
 * - Thereafter it is always px -> px, so on the frame content switches height the outer box stays pinned to the old height instead of expanding first and snapping back.
 *
 * The outer box always sets `overflow: hidden` to clip overflow during transitions; inner `p-1` / outer `-m-1` reserves 4px so child focus rings are not clipped.
 */
export function AutoHeight({ children, className }: AutoHeightProps) {
  const [inner, setInner] = React.useState<HTMLDivElement | null>(null);
  const [height, setHeight] = React.useState<number | null>(null);

  React.useEffect(() => {
    if (inner === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;
      const next = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height;
      setHeight((current) => (current === next ? current : next));
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [inner]);

  return (
    <div
      data-slot="auto-height"
      className={cn(
        "-m-1 overflow-hidden transition-[height] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
        className,
      )}
      style={height === null ? undefined : { height }}
    >
      <div ref={setInner} className="p-1">
        {children}
      </div>
    </div>
  );
}
