import type { ExplainerSummary, ExplainerVersion } from "@sigo/explainers/contract";
import { Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useState } from "react";

import { Button } from "../../ui/index.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { ExplainerContentFrame } from "./explainer-content-frame.tsx";
import { explainerLink } from "./explainer-links.ts";
import { useExplainerBody } from "./use-explainer-body.ts";
import type { useExplainerReplica } from "./use-explainer-replica.ts";

interface ReaderSelection {
  latest: ExplainerVersion;
  earlier?: ExplainerVersion;
  undo: boolean;
}

function updateSelection(
  selection: ReaderSelection | undefined,
  body: ExplainerVersion | undefined,
): ReaderSelection | undefined {
  if (!body || selection?.latest.version === body.version) return selection;
  if (!selection) return { latest: body, undo: false };
  return {
    latest: body,
    earlier: selection.undo && selection.earlier ? selection.earlier : selection.latest,
    undo: false,
  };
}

export function ExplainerReader({
  id,
  summary,
  replica,
  access,
}: {
  id: string;
  summary: ExplainerSummary | undefined;
  replica: ReturnType<typeof useExplainerReplica>;
  access: ReturnType<typeof useExplainerAccess>;
}) {
  const query = useExplainerBody(access, id, summary?.version);
  const result = query.isError ? { kind: "unavailable" as const } : query.data;
  const [selection, setSelection] = useState<ReaderSelection>();
  const next = updateSelection(selection, result?.kind === "loaded" ? result.body : undefined);
  if (next !== selection) setSelection(next);
  const displayed = next?.undo ? next.earlier : next?.latest;
  const offline = result?.kind === "offline" || replica?.status === "disconnected";
  const cached = result?.kind === "loaded" && result.cached;
  const title = displayed?.title ?? summary?.title ?? "Explainer";
  const version = displayed?.version ?? summary?.version;
  const loading = !displayed && (summary ? query.isPending : !offline && !replica?.loaded);
  return (
    <section aria-label="Explainer reader" className="flex min-h-0 flex-1 flex-col">
      <header className="flex min-h-11 items-center gap-2 border-b border-line-hair px-3">
        <Link
          {...explainerLink()}
          aria-label="Back to Explainers"
          className="grid size-7 flex-none place-items-center rounded-row text-fg-muted hover:bg-fill-hover hover:text-fg"
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
        </Link>
        <h1 className="m-0 min-w-0 flex-1 truncate text-body-lg font-semibold">{title}</h1>
        {version && (
          <span className="rounded-capsule bg-fill-regular px-2 py-0.5 text-label font-semibold">
            v{version}
          </span>
        )}
        <span className="flex-none text-body-sm">Only you</span>
      </header>
      {next?.earlier && !next.undo && (
        <div
          role="status"
          className="flex items-center gap-3 border-b border-line-hair px-3 py-2 text-label"
        >
          Updated to v{next.latest.version}
          <Button
            size="small"
            variant="secondary"
            type="button"
            onClick={() => setSelection({ ...next, undo: true })}
          >
            Undo view
          </Button>
        </div>
      )}
      {next?.undo && (
        <p role="status" className="m-0 border-b border-line-hair px-3 py-2 text-label">
          Viewing v{next.earlier?.version}
        </p>
      )}
      {displayed && (cached || offline) && (
        <p role="status" className="m-0 border-b border-line-hair px-3 py-2 text-label">
          Offline / Saved on this device
        </p>
      )}
      {displayed && (
        <details className="border-b border-line-hair px-3 py-2 text-label text-fg-muted">
          <summary className="cursor-pointer">Source note</summary>
          <p className="my-2 whitespace-pre-wrap">{displayed.sourceNote}</p>
        </details>
      )}
      {displayed ? (
        <ExplainerContentFrame html={displayed.html} version={displayed.version} />
      ) : (
        <div
          role="status"
          className="grid flex-1 place-items-center bg-surface-canvas p-8 text-center text-fg-muted"
        >
          {loading ? (
            "Loading Explainer"
          ) : (
            <div>
              <p className="font-semibold text-fg">
                {offline ? "Explainer unavailable offline" : "Could not load this Explainer"}
              </p>
              <p>
                {offline
                  ? "Connect to the internet to open this version."
                  : "Try opening this version again."}
              </p>
              {!offline && summary && (
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  onClick={() => void query.refetch()}
                >
                  Retry
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
