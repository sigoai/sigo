import type * as React from "react";

import { cn } from "./lib/utils.ts";

interface UnreadTitleProps extends React.ComponentProps<"span"> {
  unread: boolean;
}

/**
 * Item title: medium weight (500, decision 0157) in primary color when unread; regular weight in muted color when read.
 * Appends screen-reader-only "Unread" text outside the title element when unread so the title text
 * itself remains unchanged.
 */
function UnreadTitle({ unread, className, ...props }: UnreadTitleProps) {
  return (
    <>
      <span
        data-slot="unread-title"
        data-unread={unread}
        className={cn(
          "truncate",
          unread ? "font-medium text-fg" : "font-normal text-fg-muted",
          className,
        )}
        {...props}
      />
      {unread && <span className="sr-only">Unread</span>}
    </>
  );
}

export { UnreadTitle };
export type { UnreadTitleProps };
