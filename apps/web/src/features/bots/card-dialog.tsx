import type { ReactNode } from "react";

import { cn, Dialog, DialogContent, DialogTitle, thinScrollPointer } from "../../ui/index.ts";

/** A card over the page, which draws its own surface (DeskNeedsYou board). `Esc` or a press beside it closes it. */
export function CardDialog({
  open,
  label,
  beside = false,
  closeOnRouteChange = true,
  firstFocus,
  onClose,
  focusAfter,
  children,
}: {
  readonly open: boolean;
  readonly label: string;
  /** It stands next to the sidebar, whose row opened it. */
  readonly beside?: boolean;
  readonly closeOnRouteChange?: boolean | undefined;
  /** What has the focus when it opens; without it the first control. */
  readonly firstFocus?: () => HTMLElement | null;
  readonly onClose: () => void;
  /** Takes the focus when it is gone; without it the control that opened it gets it back. */
  readonly focusAfter?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      closeOnRouteChange={closeOnRouteChange}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        close={false}
        onOpenAutoFocus={(event) => {
          const element = firstFocus?.();
          if (!element) return;
          event.preventDefault();
          element.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!focusAfter) return;
          event.preventDefault();
          focusAfter();
        }}
        {...thinScrollPointer}
        className={cn(
          "thin-scroll flex max-h-[calc(100dvh-2rem)] flex-col overflow-auto rounded-panel bg-transparent p-0 shadow-none sm:max-w-155",
          beside && "lg:left-69 lg:translate-x-0",
        )}
      >
        <DialogTitle className="sr-only">{label}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}
