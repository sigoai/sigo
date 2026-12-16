import { Link, useSearch } from "@tanstack/react-router";
import { NotebookText } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { useExplainerAccess } from "./explainer-availability.ts";
import { explainerLink } from "./explainer-links.ts";
import { useOwnerExplainers } from "./owner-explainers.tsx";

export function ExplainerEntry({ sidebar = false }: { sidebar?: boolean }) {
  const { enabled } = useExplainerAccess();
  const unread = (useOwnerExplainers()?.unread.size ?? 0) > 0;
  const active = useSearch({
    strict: false,
    select: (search) => "explainers" in search && typeof search.explainers === "string",
  });
  if (!enabled) return null;
  return (
    <Link
      {...explainerLink()}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-2 rounded-row px-2 py-1.5 text-body-sm font-semibold text-fg-muted no-underline hover:bg-fill-hover hover:text-fg",
        // In the sidebar it is a 30px row whose icon fills the 18px mark slot on the sidebar's left edge (decision 0149).
        sidebar && "mx-2.5 mb-2 h-7.5 py-0 text-body",
        active && "bg-fill-hover text-fg",
      )}
    >
      <NotebookText className={cn("size-4 flex-none", sidebar && "mx-px")} aria-hidden="true" />
      Explainers
      {unread && (
        <>
          {/* oxlint-disable-next-line sigo/no-unread-dot -- DD0146 specifies a dot for Explainers outside Inbox rows. */}
          <span
            data-slot="explainer-unread"
            aria-hidden="true"
            className="ms-auto size-1.5 rounded-capsule bg-accent"
          />
          <span className="sr-only"> (unread)</span>
        </>
      )}
    </Link>
  );
}
