import { ScrollArea as ScrollAreaPrimitive } from "radix-ui";
import * as React from "react";

import { cn } from "./lib/utils.ts";

function ScrollArea({
  className,
  children,
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.Root>) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        data-slot="scroll-area-viewport"
        className="size-full rounded-[inherit] transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:ring-line-focus/50 focus-visible:outline-1"
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  );
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>) {
  return (
    <ScrollAreaPrimitive.ScrollAreaScrollbar
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      className={cn(
        "flex touch-none p-px transition-colors select-none",
        orientation === "vertical" && "h-full w-2.5 border-l border-l-transparent",
        orientation === "horizontal" && "h-2.5 flex-col border-t border-t-transparent",
        className,
      )}
      {...props}
    >
      <ScrollAreaPrimitive.ScrollAreaThumb
        data-slot="scroll-area-thumb"
        className="relative flex-1 rounded-capsule bg-line"
      />
    </ScrollAreaPrimitive.ScrollAreaScrollbar>
  );
}

interface RailScrollAreaProps extends Omit<
  React.ComponentProps<typeof ScrollAreaPrimitive.Root>,
  "type" | "scrollHideDelay"
> {
  viewportProps?: Omit<
    React.ComponentProps<typeof ScrollAreaPrimitive.Viewport>,
    "asChild" | "children" | "disableImplicitContentElement"
  > & {
    "data-slot"?: string;
  };
  contentClassName?: string;
}

/** A vertical scroller with a fixed gutter and a thumb flush with the rail edge (Decision 0133). */
function RailScrollArea({
  children,
  className,
  viewportProps,
  contentClassName,
  ...props
}: RailScrollAreaProps) {
  return (
    <ScrollAreaPrimitive.Root
      {...props}
      type="hover"
      scrollHideDelay={0}
      className={cn("rail-scroll relative flex min-h-0 flex-1 flex-col", className)}
    >
      <ScrollAreaPrimitive.Viewport
        {...viewportProps}
        disableImplicitContentElement
        className={cn("min-h-0 flex-1", viewportProps?.className)}
      >
        {/* Opt out of Radix's table sizing so row content can shrink and truncate. */}
        <ScrollAreaPrimitive.Content className={contentClassName} style={{ display: undefined }}>
          {children}
        </ScrollAreaPrimitive.Content>
      </ScrollAreaPrimitive.Viewport>
      <ScrollAreaPrimitive.Scrollbar
        orientation="vertical"
        className="rail-scrollbar flex touch-none select-none"
      >
        <ScrollAreaPrimitive.Thumb
          data-slot="rail-scrollbar-thumb"
          className="rail-scrollbar-thumb flex-1 rounded-capsule"
        />
      </ScrollAreaPrimitive.Scrollbar>
    </ScrollAreaPrimitive.Root>
  );
}

export { RailScrollArea, ScrollArea, ScrollBar };
