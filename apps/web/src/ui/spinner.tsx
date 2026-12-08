import { Loader2Icon } from "lucide-react";
import type * as React from "react";

import { cn } from "./lib/utils.ts";

/**
 * Loading spinner. Decorative by default (hidden from screen readers) when paired with button text;
 * pass `label` for standalone loading states to attach `role="status"` and an accessible name.
 */
function Spinner({ className, label, ...props }: React.ComponentProps<"svg"> & { label?: string }) {
  return (
    <Loader2Icon
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("size-4 animate-spin", className)}
      {...props}
    />
  );
}

export { Spinner };
