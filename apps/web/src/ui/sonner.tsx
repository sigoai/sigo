"use client";

import { Loader2 } from "lucide-react";
import * as React from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";

/** Viewport margins: 18px left/right, 12px top/bottom; mobileOffset governs Sonner's built-in <=600px full-width mode. */
const TOASTER_OFFSET = { top: 12, right: 18, bottom: 12, left: 18 } as const;

/** The size, corners and room around it are in `styles/sonner.css`: they depend on what the toast holds. */
const BUTTON =
  "!m-0 !h-7 !rounded-capsule !bg-transparent !px-3 !text-label !font-medium hover:!bg-fill-hover focus-visible:!ring-2 focus-visible:!ring-line-focus";

/** What just happened, with the look of a notice (`NoticeCard`, decision 0223). Several stack in the corner. */
const Toaster = ({ containerAriaLabel = "Notifications", ...props }: ToasterProps) => {
  return (
    <Sonner
      theme="dark"
      className="toaster group"
      position="bottom-right"
      // Expand vertically into a full stack when multiple toasts coexist so each final state stays readable.
      expand
      duration={7_000}
      offset={TOASTER_OFFSET}
      mobileOffset={TOASTER_OFFSET}
      closeButton
      hotkey={[]}
      containerAriaLabel={containerAriaLabel}
      // The sentence says how it went; only what still goes on has a mark.
      icons={{
        success: null,
        info: null,
        warning: null,
        error: null,
        loading: <Loader2 className="size-4 animate-spin" />,
      }}
      toastOptions={{
        closeButtonAriaLabel: "Close message",
        classNames: {
          toast:
            "!mx-auto !min-h-9 !w-fit !max-w-full !gap-1 !border-0 !bg-surface-popover !pl-4 !text-fg-on-popover !shadow-composer-focus",
          content: "!mr-1 !gap-px",
          title: "!text-body !font-medium",
          description: "!text-label !font-normal !text-fg-muted",
          closeButton:
            "!static !order-1 !size-7 !shrink-0 !transform-none !rounded-capsule !border-none !bg-transparent !text-fg-muted hover:!bg-fill-hover hover:!text-fg focus-visible:!ring-2 focus-visible:!ring-line-focus [&_svg]:!size-3",
          icon: "!m-0 !mr-1.5 !text-fg-muted",
          actionButton: `${BUTTON} !text-fg`,
          cancelButton: `${BUTTON} !text-fg-muted`,
        },
      }}
      style={{ "--width": "560px" } as React.CSSProperties}
      {...props}
    />
  );
};

export { Toaster };
export { toast } from "sonner";
