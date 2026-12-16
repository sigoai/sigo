import { Link, useSearch } from "@tanstack/react-router";
import { NotebookText } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { useExplainerAccess } from "./explainer-availability.ts";
import { explainerLink } from "./explainer-links.ts";

export function ExplainerEntry({ sidebar = false }: { sidebar?: boolean }) {
  const { enabled } = useExplainerAccess();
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
        sidebar && "mx-2 mb-2",
        active && "bg-fill-hover text-fg",
      )}
    >
      <NotebookText className="size-4" aria-hidden="true" />
      Explainers
    </Link>
  );
}
