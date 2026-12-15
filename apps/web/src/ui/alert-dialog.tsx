"use client";

import { AlertDialog as AlertDialogPrimitive } from "radix-ui";
import * as React from "react";
import { createRoot } from "react-dom/client";

import { Button, buttonVariants } from "./button.tsx";
import { cn } from "./lib/utils.ts";
import { usePortalContainer } from "./portal-container.tsx";

function AlertDialog({ ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Root>) {
  return <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />;
}

function AlertDialogTrigger({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Trigger>) {
  return <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />;
}

function AlertDialogPortal({
  container,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Portal>) {
  const defaultContainer = usePortalContainer();
  return (
    <AlertDialogPrimitive.Portal
      data-slot="alert-dialog-portal"
      container={container ?? defaultContainer}
      {...props}
    />
  );
}

function AlertDialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Overlay>) {
  return (
    <AlertDialogPrimitive.Overlay
      data-slot="alert-dialog-overlay"
      className={cn(
        "fixed inset-0 z-(--z-modal) bg-fill-scrim data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
        className,
      )}
      {...props}
    />
  );
}

const AlertDialogContent = React.forwardRef<
  React.ComponentRef<typeof AlertDialogPrimitive.Content>,
  React.ComponentProps<typeof AlertDialogPrimitive.Content> & {
    size?: "default" | "sm";
    zIndex?: number;
    portalContainer?: HTMLElement | null;
  }
>(function AlertDialogContent(
  { className, size = "default", zIndex, portalContainer, style, ...props },
  ref,
) {
  // Stacking level reads the `--z-modal` scale; inline style naturally wins over className.
  let computedZIndex: number | string = "var(--z-modal)";
  let overlayZIndex: number | string = "calc(var(--z-modal) - 1)";
  if (typeof zIndex === "number") {
    computedZIndex = zIndex;
    overlayZIndex = Math.max(0, zIndex - 1);
  }

  let contentStyle: React.CSSProperties = { zIndex: computedZIndex };
  if (style) {
    contentStyle = { ...style, zIndex: computedZIndex };
  }

  return (
    <AlertDialogPortal container={portalContainer ?? undefined}>
      <AlertDialogOverlay style={{ zIndex: overlayZIndex }} />
      <AlertDialogPrimitive.Content
        ref={ref}
        data-slot="alert-dialog-content"
        data-size={size}
        className={cn(
          "group/alert-dialog-content fixed top-[50%] left-[50%] z-(--z-modal) grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-3 rounded-panel border border-line-overlay bg-surface-modal p-5 text-fg shadow-lg duration-200 outline-none data-[size=sm]:max-w-xs data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[size=default]:sm:max-w-120",
          className,
        )}
        style={contentStyle}
        {...props}
      />
    </AlertDialogPortal>
  );
});

function AlertDialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn(
        "grid grid-rows-[auto_1fr] place-items-center gap-4.5 text-center has-data-[slot=alert-dialog-media]:grid-rows-[auto_auto_1fr] has-data-[slot=alert-dialog-media]:gap-x-6 sm:group-data-[size=default]/alert-dialog-content:place-items-start sm:group-data-[size=default]/alert-dialog-content:text-left sm:group-data-[size=default]/alert-dialog-content:has-data-[slot=alert-dialog-media]:grid-rows-[auto_1fr]",
        className,
      )}
      {...props}
    />
  );
}

function AlertDialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn(
        "mt-1.5 flex flex-col-reverse gap-2 group-data-[size=sm]/alert-dialog-content:grid group-data-[size=sm]/alert-dialog-content:grid-cols-2 sm:flex-row sm:justify-end [&>button]:h-10 [&>button]:flex-1 [&>button]:rounded-capsule [&>button]:px-3 [&>button]:text-body-lg [&>button]:leading-[22px]",
        className,
      )}
      {...props}
    />
  );
}

function AlertDialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return (
    <AlertDialogPrimitive.Title
      data-slot="alert-dialog-title"
      className={cn(
        "text-title-lg leading-6.5 font-medium text-fg sm:group-data-[size=default]/alert-dialog-content:group-has-data-[slot=alert-dialog-media]/alert-dialog-content:col-start-2",
        className,
      )}
      {...props}
    />
  );
}

function AlertDialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return (
    <AlertDialogPrimitive.Description
      data-slot="alert-dialog-description"
      className={cn("text-body-lg text-fg-muted", className)}
      {...props}
    />
  );
}

function AlertDialogMedia({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-media"
      className={cn(
        "mb-2 inline-flex size-16 items-center justify-center rounded-tile bg-fill-regular sm:group-data-[size=default]/alert-dialog-content:row-span-2 *:[svg:not([class*='size-'])]:size-8",
        className,
      )}
      {...props}
    />
  );
}

function AlertDialogAction({
  className,
  variant = "primary",
  size = "regular",
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Action> &
  Partial<Pick<React.ComponentProps<typeof Button>, "variant" | "size">>) {
  // Sigo Button does not support asChild; pass button styles directly to Radix Action to preserve close semantics.
  return (
    <AlertDialogPrimitive.Action
      data-slot="alert-dialog-action"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

function AlertDialogCancel({
  className,
  variant = "secondary",
  size = "regular",
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Cancel> &
  Partial<Pick<React.ComponentProps<typeof Button>, "variant" | "size">>) {
  return (
    <AlertDialogPrimitive.Cancel
      data-slot="alert-dialog-cancel"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export interface ConfirmOptions {
  title?: React.ReactNode;
  content?: React.ReactNode;
  description?: React.ReactNode;
  cancelText?: React.ReactNode;
  confirmText?: React.ReactNode;
  cancel?: boolean;
  contentClassName?: string;
  footerClassName?: string;
  buttonClassName?: string;
  confirmClassName?: string;
  closeHandle?: boolean;
  onClose?: (result: boolean) => void;
  cancelProps?: Omit<React.ComponentProps<typeof Button>, "children" | "onClick">;
  confirmProps?: Omit<React.ComponentProps<typeof Button>, "children" | "onClick">;
}

function ConfirmDialog({
  options,
  onConfirm,
  onCancel,
}: {
  options: ConfirmOptions;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [open, setOpen] = React.useState(true);
  const content = options.content ?? options.description;
  const showCancel = options.cancel !== false;
  const confirmButtonProps = options.confirmProps;
  const cancelClassName = cn(options.buttonClassName, options.cancelProps?.className);
  const confirmClassName = cn(
    options.buttonClassName,
    options.confirmClassName,
    confirmButtonProps?.className,
  );

  const handleConfirm = () => {
    setOpen(false);
    onConfirm();
  };

  const handleCancel = () => {
    setOpen(false);
    onCancel();
  };

  return (
    <AlertDialog open={open} onOpenChange={(value) => !value && handleCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          {options.title && <AlertDialogTitle>{options.title}</AlertDialogTitle>}
          {content && (
            <AlertDialogDescription asChild>
              <div className={options.contentClassName}>{content}</div>
            </AlertDialogDescription>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter className={options.footerClassName}>
          {showCancel && (
            <Button
              variant="secondary"
              {...options.cancelProps}
              className={cancelClassName}
              onClick={handleCancel}
            >
              {options.cancelText || "Cancel"}
            </Button>
          )}
          <Button {...confirmButtonProps} className={confirmClassName} onClick={handleConfirm}>
            {options.confirmText || "Confirm"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Imperative confirmation dialog returning whether the user confirmed. Used where a dialog cannot be mounted in JSX. */
function confirm(options: ConfirmOptions = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    let closed = false;

    const cleanup = (result: boolean) => {
      if (closed) {
        return;
      }
      closed = true;
      options.onClose?.(result);
      root.unmount();
      container.remove();
      resolve(result);
    };

    const handleConfirm = () => {
      cleanup(true);
    };

    const handleCancel = () => {
      cleanup(false);
    };

    root.render(
      <ConfirmDialog options={options} onConfirm={handleConfirm} onCancel={handleCancel} />,
    );
  });
}

/**
 * Compact confirmation used in Settings (decision 0140): card surface, `body-lg` title, and small right-aligned
 * buttons instead of the default full-width 40px footer.
 */
const COMPACT_CONFIRM_CLASS = {
  content: "gap-3.5 bg-surface-card p-5 sm:max-w-100",
  header: "gap-3.5",
  title: "m-0 text-body-lg font-semibold",
  description: "text-body leading-5 text-fg-muted",
  footer:
    "mt-1 [&>button]:h-6.5 [&>button]:flex-none [&>button]:px-3 [&>button]:text-label [&>button]:leading-4",
} as const;

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
  COMPACT_CONFIRM_CLASS,
  confirm,
};
