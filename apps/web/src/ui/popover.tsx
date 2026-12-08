"use client";

import { Popover as PopoverPrimitive } from "radix-ui";
import * as React from "react";

import {
  OVERLAY_ANIMATION_CLASS,
  overlayContentVariants,
  type OverlayContentVariants,
} from "./lib/overlay-shell.ts";
import { cn } from "./lib/utils.ts";
import { usePortalContainer } from "./portal-container.tsx";

function Popover({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

function PopoverTrigger({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverArrow({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Arrow>) {
  return <PopoverPrimitive.Arrow data-slot="popover-arrow" {...props} />;
}

/**
 * Stop wheel event bubbling at the overlay root: Radix Dialog's RemoveScroll listens on `document`
 * and unconditionally calls `preventDefault` on scrollable lists portaled to body, freezing wheel scrolling.
 * Stopping propagation here fixes it without affecting behavior when no dialog is open.
 */
function PopoverContent({
  className,
  align = "center",
  sideOffset = 4,
  variant,
  portalContainer,
  onWheel,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> &
  OverlayContentVariants & {
    portalContainer?: HTMLElement | null | undefined;
  }) {
  const defaultContainer = usePortalContainer();
  return (
    <PopoverPrimitive.Portal container={portalContainer ?? defaultContainer}>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        onWheel={(event) => {
          event.stopPropagation();
          onWheel?.(event);
        }}
        className={cn(
          overlayContentVariants({ variant }),
          OVERLAY_ANIMATION_CLASS,
          "max-w-[768px] origin-(--radix-popover-content-transform-origin) overflow-clip",
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}

function PopoverAnchor({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="popover-header" className={cn("flex flex-col", className)} {...props} />;
}

function PopoverTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <div
      data-slot="popover-title"
      className={cn("text-body leading-[22px] font-medium text-fg-on-popover", className)}
      {...props}
    />
  );
}

function PopoverDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="popover-description"
      className={cn("text-body leading-[22px] text-fg-muted", className)}
      {...props}
    />
  );
}

export {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverArrow,
  PopoverAnchor,
  PopoverHeader,
  PopoverTitle,
  PopoverDescription,
};
