import * as React from "react";

import { cn } from "./lib/utils.ts";

/** Skeleton block: purely visual loading placeholder without text; host provides screen-reader status text. */
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden="true"
      className={cn("animate-pulse rounded-inner bg-fill-strong", className)}
      {...props}
    />
  );
}

export { Skeleton };
