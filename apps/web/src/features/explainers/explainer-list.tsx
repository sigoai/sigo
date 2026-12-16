import type { ExplainerSummary } from "@sigo/explainers/contract";
import { Link } from "@tanstack/react-router";
import { ChevronRight, NotebookText } from "lucide-react";
import { useState } from "react";

import { cn } from "../../ui/index.ts";
import { closeExplainerLink, explainerLink } from "./explainer-links.ts";
import type { useExplainerReplica } from "./use-explainer-replica.ts";

const RECENT_MS = 30 * 24 * 60 * 60 * 1000;
const EMPTY_ROWS: readonly ExplainerSummary[] = [];

function ExplainerRows({ items, label }: { items: readonly ExplainerSummary[]; label: string }) {
  return (
    <ul aria-label={label} className="m-0 list-none divide-y divide-line-hair p-0">
      {items.map((item) => {
        const date = new Date(item.updatedAt);
        return (
          <li key={item.id}>
            <Link
              {...explainerLink(item.id)}
              className="flex items-center gap-4 rounded-row p-2 py-3.5 text-fg no-underline hover:bg-fill-hover"
            >
              <span className="grid h-11 w-17 flex-none place-items-center rounded-inner border border-line-hair bg-surface-ground text-accent">
                <NotebookText aria-hidden="true" className="size-5" />
              </span>
              <span className="min-w-0 flex-1 truncate text-body-lg font-semibold">
                {item.title}
              </span>
              <time dateTime={date.toISOString()} className="text-label text-fg-muted">
                {date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}
              </time>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function ExplainerList({
  replica,
  standalone,
}: {
  replica: ReturnType<typeof useExplainerReplica>;
  standalone: boolean;
}) {
  const [olderOpen, setOlderOpen] = useState(false);
  const [cutoff] = useState(() => Date.now() - RECENT_MS);
  const items = (replica?.rows ?? EMPTY_ROWS).toSorted((a, b) => b.updatedAt - a.updatedAt);
  const recent = items.filter((item) => item.updatedAt > cutoff);
  const older = items.filter((item) => item.updatedAt <= cutoff);
  return (
    <main aria-label="Explainers" className="m-0 max-w-none flex-1 overflow-y-auto p-0">
      <div className="mx-auto max-w-216 px-8 py-11">
        {standalone && (
          <Link
            {...closeExplainerLink()}
            className="mb-3 inline-flex items-center gap-1 text-label text-fg-muted hover:text-fg"
          >
            <ChevronRight aria-hidden="true" className="size-3 rotate-180" />
            My computers
          </Link>
        )}
        <h1 className="mb-6 text-headline font-semibold">Explainers</h1>
        {replica?.status === "disconnected" && (
          <p role="status" className="text-label text-fg-muted">
            Offline
          </p>
        )}
        {items.length ? (
          <>
            <ExplainerRows items={recent} label="Recently used" />
            {older.length > 0 && (
              <>
                <button
                  type="button"
                  aria-expanded={olderOpen}
                  onClick={() => setOlderOpen(!olderOpen)}
                  className="mt-4 flex items-center gap-2 rounded-row px-2 py-1 text-body-sm font-semibold text-fg-muted hover:bg-fill-hover"
                >
                  <ChevronRight
                    className={cn("size-4", olderOpen && "rotate-90")}
                    aria-hidden="true"
                  />
                  Older
                </button>
                {olderOpen && <ExplainerRows items={older} label="Older" />}
              </>
            )}
          </>
        ) : (
          <p
            role="status"
            className="flex min-h-60 items-center justify-center text-center text-fg-muted"
          >
            {replica?.loaded
              ? "Ask an agent to explain something. It will appear here."
              : replica?.status === "disconnected"
                ? "Your Explainers are unavailable offline."
                : "Loading Explainers"}
          </p>
        )}
      </div>
    </main>
  );
}
