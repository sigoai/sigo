"use client";

import { AlertTriangle, CheckCircle2, Info, Loader2, XOctagon } from "lucide-react";
import * as React from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";

import { TOASTER_SELECTOR } from "./lib/toast-layer.ts";

/**
 * Sonner layout patch:
 * 1. Explicitly restore pointer events on toaster: Radix sets `pointer-events: none` on body while a modal is open;
 * 2. Top-align icon with title;
 * 3. Switch to grid layout when action / cancel buttons are present so buttons sit on their own row.
 */
const SONNER_LAYOUT_PATCH = `
${TOASTER_SELECTOR} { pointer-events: auto; }
[data-sonner-toast] { align-items: start !important; }
[data-sonner-toast]:has([data-button]) {
  display: grid !important;
  grid-template-columns: auto auto 1fr;
  gap: 12px 8px !important;
}
[data-sonner-toast]:has([data-button]):has([data-icon]) { grid-template-columns: auto auto auto 1fr; }
[data-sonner-toast]:has([data-button]) > [data-icon] { grid-area: 1/1; }
[data-sonner-toast]:has([data-button]) > [data-content] { grid-area: 1/1/auto/-1; }
[data-sonner-toast]:has([data-button]):has([data-icon]) > [data-content] { grid-column: 2/-1; }
[data-sonner-toast]:has([data-button]) > [data-cancel] { grid-row: 2; grid-column: 1; }
[data-sonner-toast]:has([data-button]) > [data-action] { grid-row: 2; grid-column: 2; }
[data-sonner-toast]:has([data-button]):has([data-icon]) > [data-cancel] { grid-column: 2; }
[data-sonner-toast]:has([data-button]):has([data-icon]) > [data-action] { grid-column: 3; }
[data-sonner-toast]:has([data-button]):not(:has([data-cancel])) > [data-action] { grid-column: 1; }
[data-sonner-toast]:has([data-button]):has([data-icon]):not(:has([data-cancel])) > [data-action] { grid-column: 2; }
`;

/** Viewport margins: 18px left/right, 12px top/bottom; mobileOffset governs Sonner's built-in <=600px full-width mode. */
const TOASTER_OFFSET = { top: 12, right: 18, bottom: 12, left: 18 } as const;

const Toaster = ({ containerAriaLabel = "Notifications", ...props }: ToasterProps) => {
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: SONNER_LAYOUT_PATCH }} />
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
        icons={{
          success: <CheckCircle2 className="size-5" />,
          info: <Info className="size-5" />,
          warning: <AlertTriangle className="size-5" />,
          error: <XOctagon className="size-5" />,
          loading: <Loader2 className="size-5 animate-spin" />,
        }}
        toastOptions={{
          classNames: {
            toast:
              "!bg-surface-card !border !border-solid !border-line !rounded-card !p-4 !shadow-overlay !gap-2",
            content: "!pr-8 !gap-[2px]",
            title: "!text-body !font-medium !leading-[22px] !text-fg flex gap-2 items-center ",
            description: "!text-body !font-normal !leading-[22px] !text-fg-muted",
            closeButton:
              "!absolute !right-[11px] !top-[11px] !left-auto !bottom-auto !transform-none !size-[26px] !rounded-capsule !border-none !bg-transparent !text-fg-muted hover:!text-fg [&_svg]:!size-5 !opacity-100",
            icon: "!w-[22px] !h-[22px] !shrink-0 !flex !items-center !justify-center",
            actionButton:
              "!bg-fg !text-surface-canvas !rounded-capsule !px-1.5 !py-1 !text-label !font-medium !leading-[18px] !border-none !h-auto !min-h-0 !ml-0 !w-auto",
            cancelButton:
              "!bg-fill-regular !text-fg !rounded-capsule !px-1.5 !py-1 !text-label !font-medium !leading-[18px] !border-none !h-auto !min-h-0 !ml-0 !w-auto",
            error:
              "[&_[data-title]]:!text-danger [&_[data-description]]:!text-danger [&_[data-icon]]:!text-danger",
            warning:
              "[&_[data-title]]:!text-status-attention [&_[data-description]]:!text-status-attention [&_[data-icon]]:!text-status-attention",
          },
        }}
        style={
          {
            "--normal-bg": "var(--color-surface-card)",
            "--normal-text": "var(--color-fg)",
            "--normal-border": "var(--color-line)",
            "--success-bg": "var(--color-surface-card)",
            "--success-text": "var(--color-fg)",
            "--success-border": "var(--color-line)",
            "--error-bg": "var(--color-surface-card)",
            "--error-text": "var(--color-danger)",
            "--error-border": "var(--color-line)",
            "--warning-bg": "var(--color-surface-card)",
            "--warning-text": "var(--color-status-attention)",
            "--warning-border": "var(--color-line)",
            "--info-bg": "var(--color-surface-card)",
            "--info-text": "var(--color-fg)",
            "--info-border": "var(--color-line)",
            "--border-radius": "var(--radius-card)",
            "--width": "308px",
          } as React.CSSProperties
        }
        {...props}
      />
    </>
  );
};

export { Toaster };
export { toast } from "sonner";
