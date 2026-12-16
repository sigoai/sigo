import { Link } from "@tanstack/react-router";

import { cn } from "../../ui/index.ts";
import { useExplainerAccess } from "./explainer-availability.ts";
import { closeExplainerLink, EXPLAINER_LIST } from "./explainer-links.ts";
import { ExplainerList } from "./explainer-list.tsx";
import { ExplainerReader } from "./explainer-reader.tsx";
import { useExplainerReplica } from "./use-explainer-replica.ts";

export function ExplainersView({
  requested,
  standalone = false,
}: {
  requested: string;
  standalone?: boolean;
}) {
  const access = useExplainerAccess();
  const replica = useExplainerReplica(access);
  if (!access.enabled) {
    return (
      <section className="workbench-cover flex-1 items-center justify-center gap-2 text-fg-muted">
        <p role="status">{access.pending ? "Loading Explainers" : "Explainers are unavailable"}</p>
        {!access.pending && <Link {...closeExplainerLink()}>Back</Link>}
      </section>
    );
  }

  return (
    <section
      className={cn("workbench-cover flex-1 pr-2 pb-2", standalone ? "pt-2 pl-2" : "pt-13 pl-3")}
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-card bg-surface-card">
        {requested === EXPLAINER_LIST ? (
          <ExplainerList replica={replica} standalone={standalone} />
        ) : (
          <ExplainerReader
            key={JSON.stringify([access.origin, access.accountId, requested])}
            id={requested}
            summary={replica?.rows.find(({ id }) => id === requested)}
            replica={replica}
            access={access}
          />
        )}
      </div>
    </section>
  );
}
