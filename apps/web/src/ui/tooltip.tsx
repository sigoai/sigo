"use client";

import { Tooltip as TooltipPrimitive } from "radix-ui";
import * as React from "react";

import { cn } from "./lib/utils.ts";
import { usePortalContainer } from "./portal-container.tsx";

function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  );
}

function Tooltip({ ...props }: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />;
}

function TooltipTrigger({ ...props }: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

type TooltipContentProps = React.ComponentProps<typeof TooltipPrimitive.Content> & {
  color?: keyof typeof tooltipColorMap;
  showArrow?: boolean;
  arrowClassName?: string;
};

const tooltipColorMap = {
  default: {
    content: "bg-surface-tooltip text-fg-on-tooltip border-fg-on-tooltip/10",
    arrow: "bg-surface-tooltip fill-surface-tooltip border-fg-on-tooltip/10 border-r border-b",
  },
  inverted: {
    content: "bg-fg text-surface-canvas border-transparent",
    arrow: "bg-fg fill-fg",
  },
  // For content that reads like a small popover, with its own quiet text.
  popover: {
    content: "bg-surface-popover text-fg-on-popover border-line-overlay",
    arrow: "bg-surface-popover fill-surface-popover",
  },
} as const;

const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  TooltipContentProps
>(function TooltipContent(
  {
    className,
    sideOffset = 0,
    color = "default",
    showArrow = true,
    arrowClassName,
    children,
    ...props
  },
  ref,
) {
  const colors = tooltipColorMap[color];
  const defaultContainer = usePortalContainer();
  return (
    <TooltipPrimitive.Portal container={defaultContainer}>
      <TooltipPrimitive.Content
        ref={ref}
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-(--z-tooltip) w-fit origin-(--radix-tooltip-content-transform-origin) animate-in rounded-card border px-3 py-2 text-label leading-5 shadow-overlay fade-in-0 zoom-in-95 has-[[data-slot=tooltip-title]]:flex has-[[data-slot=tooltip-title]]:w-80 has-[[data-slot=tooltip-title]]:flex-col has-[[data-slot=tooltip-title]]:gap-1 has-[[data-slot=tooltip-title]]:p-3 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          colors.content,
          className,
        )}
        {...props}
      >
        {children}
        {showArrow && (
          <TooltipPrimitive.Arrow
            className={cn(
              "z-(--z-tooltip) size-2.5 -translate-y-1/2 rotate-45 rounded-tile",
              colors.arrow,
              arrowClassName,
            )}
          />
        )}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
});

function TooltipTitle({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="tooltip-title"
      className={cn("text-body leading-5.5 font-medium text-current", className)}
      {...props}
    />
  );
}

function TooltipDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="tooltip-description"
      className={cn("text-label leading-4.5 font-medium text-current/70", className)}
      {...props}
    />
  );
}

export {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
  TooltipTitle,
  TooltipDescription,
};
export type { TooltipContentProps };
