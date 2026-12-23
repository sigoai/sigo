import type { ExplainerHistory as History } from "@sigo/explainers/contract";
import { Link } from "@tanstack/react-router";
import { ChevronDown, Columns2, History as HistoryIcon } from "lucide-react";

import {
  Button,
  buttonVariants,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../ui/index.ts";
import { settingsLink } from "../settings/settings-links.ts";
import { explainerShortDate } from "./explainer-deletion.tsx";

export function ExplainerHistory({
  displayed,
  open,
  onOpenChange,
  history,
  onSelect,
  error,
  onRetry,
}: {
  displayed: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  history: History | undefined;
  onSelect: (version: number) => void;
  error: boolean;
  onRetry: () => void;
}) {
  const versions = history?.versions ?? [];
  const latest = versions[0]?.version;
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="small"
          variant="ghost"
          className="ms-1 shrink-0 gap-1.5 text-fg-muted"
          aria-label={`v${displayed} version history`}
        >
          v{displayed}
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Version history"
        className="w-100 max-w-[calc(100vw-2rem)] p-1.5"
      >
        <h2 className="m-0 px-2.5 pt-2.5 pb-1.5 text-body font-semibold">Versions</h2>
        {error ? (
          <div className="flex items-center gap-2 p-2.5 text-body-sm text-fg-muted">
            <span role="status">Could not load version history.</span>
            <Button type="button" size="small" onClick={onRetry}>
              Try again
            </Button>
          </div>
        ) : !history ? (
          <p role="status" className="m-0 px-2.5 py-3 text-body-sm text-fg-muted">
            Loading version history
          </p>
        ) : (
          <div className="max-h-[55dvh] overflow-auto">
            {versions.map(({ version, reason, publishedAt }) => (
              <button
                key={version}
                type="button"
                aria-current={version === displayed || undefined}
                className={cn(
                  "flex min-h-13 w-full items-center gap-2.5 rounded-row px-2.5 text-start text-body hover:bg-fill-hover",
                  version === displayed && "bg-fill-regular",
                )}
                onClick={() => onSelect(version)}
              >
                <span className="w-8 flex-none font-mono text-body-sm">v{version}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{reason}</span>
                  <time
                    className="block text-body-sm text-fg-muted"
                    dateTime={new Date(publishedAt).toISOString()}
                  >
                    {new Date(publishedAt).toLocaleString(undefined, {
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </time>
                </span>
                {version === latest && <span className="text-body-sm text-fg-muted">Latest</span>}
              </button>
            ))}
          </div>
        )}
        {history && history.hidden > 0 && (
          <div className="mt-1 flex items-center gap-3 border-t border-line-hair p-2.5">
            <span className="flex-1 text-body-sm text-fg-muted">
              {history.hidden} older {history.hidden === 1 ? "version is" : "versions are"} kept.{" "}
              {history.days === 7 ? "Free" : "Pro"} shows the last {history.days} days.
            </span>
            <Link
              {...settingsLink("plan")}
              className={cn(buttonVariants({ size: "small" }), "no-underline")}
            >
              Compare plans
            </Link>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function EarlierExplainerVersion({
  version,
  publishedAt,
  latest,
  restoring,
  onBack,
  onCompare,
  onRestore,
}: {
  version: number;
  publishedAt: number;
  latest: number;
  restoring: boolean;
  onBack: () => void;
  onCompare: () => void;
  onRestore: () => void;
}) {
  return (
    <div className="flex min-h-11.5 shrink-0 flex-wrap items-center gap-2 border-b border-line-hair bg-fill-faint px-5 py-1.5 text-body">
      <HistoryIcon className="size-4" aria-hidden="true" />
      <span role="status" className="min-w-fit flex-1">
        <strong className="font-semibold">Viewing v{version}</strong>
        <span className="ms-1 text-fg-muted">from {explainerShortDate(publishedAt)}.</span>
      </span>
      <Button type="button" size="small" variant="ghost" onClick={onCompare}>
        <Columns2 className="size-3.5" aria-hidden="true" /> Compare with v{latest}
      </Button>
      <Button type="button" size="small" variant="ghost" loading={restoring} onClick={onRestore}>
        Restore as v{latest + 1}
      </Button>
      <Button type="button" size="small" onClick={onBack}>
        Back to v{latest}
      </Button>
    </div>
  );
}
