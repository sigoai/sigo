import * as React from "react";

import { cn } from "./lib/utils.ts";

const Textarea = React.forwardRef<HTMLTextAreaElement, React.ComponentPropsWithoutRef<"textarea">>(
  ({ className, ...props }, ref) => {
    return (
      <textarea
        ref={ref}
        data-slot="textarea"
        className={cn(
          "field-sizing-content min-h-16 w-full rounded-card border border-line-well bg-fill-regular px-3 py-2 text-body transition-colors outline-none placeholder:text-fg-muted focus-visible:border-line-well-focus disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger",
          className,
        )}
        {...props}
      />
    );
  },
);
Textarea.displayName = "Textarea";

export { Textarea };
