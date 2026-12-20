import { useStore } from "@sigo/state/react";
import { XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import * as React from "react";

import { buttonVariants } from "./button.tsx";
import { useCloseDialogOnRouteChange } from "./hooks/use-close-dialog-on-route-change.ts";
import { keepOpenOnToastInteraction } from "./lib/toast-layer.ts";
import { cn } from "./lib/utils.ts";
import { DialogStackBoundary, useModalStackStore } from "./modal-stack-provider.tsx";
import { portalScopeId, usePortalContainer } from "./portal-container.tsx";

// ==================== Width Presets ====================

/**
 * Desktop (>= sm) dialog width presets; call sites should not pass `max-w-*` or `w-*`.
 * - `sm` 420px: narrow single-task dialog
 * - `default` 480px: forms / confirmations / details
 * - `lg` 560px: multi-column content (DeskNewTerminal)
 * - `wide` 640px: two-column modal (DeskAddPhone)
 * - `xl` 720px: wide tables
 * - `palette` 680px: command palette (DeskPalette)
 * Mobile always renders as a full-width bottom sheet; presets do not apply.
 */
type DialogSize = "sm" | "default" | "lg" | "wide" | "xl" | "palette";

const DIALOG_SIZE_CLASS: Record<DialogSize, string> = {
  sm: "sm:max-w-105",
  default: "sm:max-w-120",
  lg: "sm:max-w-140",
  wide: "sm:max-w-160",
  xl: "sm:max-w-180",
  palette: "sm:max-w-170",
};

// ==================== Dialog Root ====================

function Dialog({
  closeOnRouteChange = true,
  defaultOpen,
  open: openProp,
  onOpenChange,
  ...props
}: Omit<React.ComponentProps<typeof DialogPrimitive.Root>, "onOpenChange"> & {
  closeOnRouteChange?: boolean;
  // Radix's onOpenChange is a method signature; redeclare as an arrow property to avoid unbound-method.
  onOpenChange?: (open: boolean) => void;
}) {
  const isControlled = openProp !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(Boolean(defaultOpen));
  let open = uncontrolledOpen;

  if (isControlled) {
    open = openProp;
  }

  function handleOpenChange(value: boolean) {
    if (!isControlled) {
      setUncontrolledOpen(value);
    }
    onOpenChange?.(value);
  }

  useCloseDialogOnRouteChange(closeOnRouteChange && open, handleOpenChange);

  return (
    <DialogStackBoundary>
      <DialogPrimitive.Root
        data-slot="dialog"
        open={open}
        onOpenChange={handleOpenChange}
        {...props}
      />
    </DialogStackBoundary>
  );
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  container,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  const defaultContainer = usePortalContainer();
  return (
    <DialogPrimitive.Portal
      data-slot="dialog-portal"
      container={container ?? defaultContainer}
      {...props}
    />
  );
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

// forwardRef ensures Presence can get the Overlay DOM ref to detect exit animations and defer unmounting.
const DialogOverlay = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Overlay>,
  React.ComponentProps<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => {
  return (
    <DialogPrimitive.Overlay
      ref={ref}
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-(--z-modal) bg-fill-scrim data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
        className,
      )}
      {...props}
    />
  );
});
DialogOverlay.displayName = "DialogOverlay";

type DialogContentProps = React.ComponentProps<typeof DialogPrimitive.Content> & {
  close?: boolean;
  showCloseButton?: boolean;
  overlay?: boolean;
  /** Extra classes for the scrim, e.g. the lighter Settings scrim (decision 0158). */
  overlayClassName?: string;
  zIndex?: number;
  portalContainer?: HTMLElement | null;
  /**
   * Desktop vertical anchor. `center` (default) centers vertically; `top` pins the top edge at 12vh and grows downward,
   * useful for dialogs whose content height changes with interaction to prevent top controls from jumping. Ignored on mobile.
   */
  anchor?: "center" | "top";
  /** Desktop width preset; see `DIALOG_SIZE_CLASS`. */
  size?: DialogSize;
};

const DialogContent = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(function DialogContent(
  {
    className,
    style,
    children,
    close,
    showCloseButton,
    overlay = true,
    overlayClassName,
    zIndex,
    portalContainer,
    anchor = "center",
    size = "default",
    onInteractOutside,
    ...props
  },
  ref,
) {
  const instanceId = React.useId();
  const defaultPortalContainer = usePortalContainer();
  const scope = portalScopeId(portalContainer ?? defaultPortalContainer);
  const stackKey = `${scope}|${instanceId}`;
  const modalStackStore = useModalStackStore();
  const stack = useStore(modalStackStore.view, (entries) => entries).filter((id) =>
    id.startsWith(`${scope}|`),
  );
  const [contentNode, setContentNode] = React.useState<HTMLDivElement | null>(null);

  function setContentRef(node: HTMLDivElement | null) {
    setContentNode(node);
    if (typeof ref === "function") {
      ref(node);
    } else if (ref) {
      ref.current = node;
    }
  }

  // The outer wrapper may stay mounted while closed. Register on the Radix content node mount and unregister on exit unmount.
  React.useLayoutEffect(() => {
    if (contentNode) return modalStackStore.register(stackKey);
  }, [contentNode, modalStackStore, stackKey]);

  const isTopmost = stack[stack.length - 1] === stackKey;
  // Topmost modal sits at `--z-modal`, underlying layer steps back by 10, and overlay steps back by 1. Uses calc for CSS variables.
  let computedZIndex: number | string = "calc(var(--z-modal) - 10)";
  if (isTopmost) {
    computedZIndex = "var(--z-modal)";
  }
  let overlayZIndex: number | string = "calc(var(--z-modal) - 1)";
  if (typeof zIndex === "number") {
    computedZIndex = zIndex;
    overlayZIndex = Math.max(0, zIndex - 1);
  }
  let contentStyle: React.CSSProperties = { zIndex: computedZIndex };
  if (style) {
    contentStyle = { ...style, zIndex: computedZIndex };
  }

  let overlayEl: React.ReactNode = null;
  if (overlay && isTopmost) {
    overlayEl = <DialogOverlay className={overlayClassName} style={{ zIndex: overlayZIndex }} />;
  }

  let shouldShowCloseButton = true;
  if (typeof close === "boolean") {
    shouldShowCloseButton = close;
  }
  if (typeof showCloseButton === "boolean") {
    shouldShowCloseButton = showCloseButton;
  }

  let closeButtonEl: React.ReactNode = null;
  if (shouldShowCloseButton) {
    closeButtonEl = (
      <DialogPrimitive.Close
        data-slot="dialog-close"
        className="absolute top-4.5 right-4 grid size-7 cursor-pointer place-items-center rounded-capsule border-0 bg-fill-regular text-fg-subtle transition-colors hover:bg-fill-strong hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5"
      >
        <XIcon />
        <span className="sr-only">Close</span>
      </DialogPrimitive.Close>
    );
  }

  const headerCloseOffsetClassName = shouldShowCloseButton
    ? "sm:[&_[data-slot=dialog-header]]:mr-7 max-sm:[&_[data-slot=dialog-header]]:mx-7"
    : "";

  return (
    <DialogPortal data-slot="dialog-portal" container={portalContainer ?? undefined}>
      {overlayEl}
      <DialogPrimitive.Content
        ref={setContentRef}
        data-slot="dialog-content"
        className={cn(
          // Base styles: 0055/0056 panel surface, modal shadow + 0.5px hairline ring.
          "fixed grid w-full gap-3 border-0 bg-surface-card p-5 text-fg shadow-[var(--elevation-modal),0_0_0_0.5px_var(--line-hair)] duration-200 outline-none [&>[data-slot=scroll-area]]:-mx-5 [&>[data-slot=scroll-area]]:px-5",
          // Mobile: slide up from bottom
          "max-sm:inset-x-0 max-sm:bottom-0 max-sm:rounded-t-panel max-sm:data-[state=closed]:animate-out max-sm:data-[state=closed]:fade-out-0 max-sm:data-[state=closed]:slide-out-to-bottom max-sm:data-[state=open]:animate-in max-sm:data-[state=open]:fade-in-0 max-sm:data-[state=open]:slide-in-from-bottom",
          // Desktop: centered dialog with 16px horizontal viewport margin (min(max-w, calc(100% - 32px)))
          "sm:left-[50%] sm:w-[calc(100%-2rem)] sm:translate-x-[-50%] sm:rounded-panel sm:data-[state=closed]:animate-out sm:data-[state=closed]:fade-out-0 sm:data-[state=closed]:zoom-out-95 sm:data-[state=open]:animate-in sm:data-[state=open]:fade-in-0 sm:data-[state=open]:zoom-in-95",
          DIALOG_SIZE_CLASS[size],
          anchor === "top" ? "sm:top-[12vh]" : "sm:top-[50%] sm:translate-y-[-50%]",
          headerCloseOffsetClassName,
          className,
        )}
        style={contentStyle}
        {...props}
        onInteractOutside={keepOpenOnToastInteraction(onInteractOutside)}
      >
        {children}
        {closeButtonEl}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
});

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("mb-1.5 flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "mt-1.5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end [&>button]:h-10 [&>button]:flex-1 [&>button]:rounded-capsule [&>button]:px-3 [&>button]:text-body-lg [&>button]:leading-[22px]",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close className={buttonVariants({ variant: "outline", size: "large" })}>
          Close
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-title-lg leading-6.5 font-medium text-fg", className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-body-lg text-fg-muted", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};

export type { DialogContentProps, DialogSize };
