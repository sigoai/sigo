import type * as React from "react";

import { cn } from "../lib/utils.ts";

interface EmptyStateProps extends React.ComponentProps<"div"> {
  /** Decorative icon (lucide 20), placed inside a `--fill-regular` circular background */
  icon?: React.ReactNode;
  /** Optional action (secondary sm Button) */
  action?: React.ReactNode;
}

/**
 * Empty state: icon + one-sentence description (`body` muted) + optional action, centered; adds no outer card,
 * leaving the container to the host (Panel / DataTable / page). Keep the description in children to a single sentence.
 */
function EmptyState({ icon, action, className, children, ...props }: EmptyStateProps) {
  return (
    <div
      data-slot="empty-state"
      className={cn(
        "flex min-w-0 flex-col items-center justify-center gap-3 p-panel-p text-center",
        className,
      )}
      {...props}
    >
      {icon && (
        <span
          data-slot="empty-state-icon"
          aria-hidden="true"
          className="flex size-10 shrink-0 items-center justify-center rounded-capsule bg-fill-regular text-fg-muted [&_svg:not([class*='size-'])]:size-5"
        >
          {icon}
        </span>
      )}
      <p className="max-w-sm text-body text-balance text-fg-muted">{children}</p>
      {action}
    </div>
  );
}

export { EmptyState };
export type { EmptyStateProps };
