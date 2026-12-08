import { cva, type VariantProps } from "class-variance-authority";
import { XIcon } from "lucide-react";
import * as React from "react";

import { cn } from "./lib/utils.ts";

const alertVariants = cva(
  "relative grid w-full grid-cols-[0_1fr] items-start gap-y-0.5 rounded-card border px-4 py-3 text-body-lg has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr] has-[>svg]:gap-x-3 [&>svg]:size-4 [&>svg]:translate-y-0.5 [&>svg]:text-current",
  {
    variants: {
      variant: {
        default: "bg-surface-card text-fg-on-card",
        banner:
          "block rounded-none border-0 bg-fill-primary text-center text-fg-on-primary *:data-[slot=alert-description]:justify-items-center *:data-[slot=alert-description]:text-fg-on-primary",
        destructive:
          "bg-surface-card text-danger *:data-[slot=alert-description]:text-danger/90 [&>svg]:text-current",
        "destructive-banner":
          "block rounded-none border-0 border-b border-danger/20 bg-danger/10 text-center text-danger *:data-[slot=alert-description]:justify-items-center *:data-[slot=alert-description]:text-danger",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

type AlertProps = React.ComponentProps<"div"> &
  VariantProps<typeof alertVariants> & {
    /** Shows a close button when provided; the call site is responsible for clearing state. */
    onDismiss?: () => void;
    /** Accessible label for the close button. */
    dismissLabel?: string;
  };

function Alert({
  className,
  variant,
  onDismiss,
  dismissLabel = "Dismiss",
  children,
  ...props
}: AlertProps) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(alertVariants({ variant }), onDismiss && "pr-10", className)}
      {...props}
    >
      {children}
      {onDismiss && (
        <button
          type="button"
          data-slot="alert-dismiss"
          aria-label={dismissLabel}
          onClick={onDismiss}
          className="absolute top-2 right-2 inline-flex size-6 cursor-pointer items-center justify-center rounded-capsule text-fg-muted outline-none hover:text-fg focus-visible:ring-[3px] focus-visible:ring-line-focus/50"
        >
          <XIcon className="size-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn("col-start-2 line-clamp-1 min-h-4 font-medium tracking-tight", className)}
      {...props}
    />
  );
}

function AlertDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "col-start-2 grid justify-items-start gap-1 text-body-lg text-fg-muted [&_p]:leading-relaxed",
        className,
      )}
      {...props}
    />
  );
}

export { Alert, AlertTitle, AlertDescription };
export type { AlertProps };
