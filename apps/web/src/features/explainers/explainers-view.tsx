import type { ExplainerSummary } from "@sigo/explainers/contract";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { cn } from "../../ui/index.ts";
import { useExplainerAccess } from "./explainer-availability.ts";
import { ExplainerDeleteDialog, ExplainerUndoNotice } from "./explainer-deletion.tsx";
import { useExplainerDeletion } from "./explainer-lifecycle.ts";
import { closeExplainerLink, EXPLAINER_LIST, explainerLink } from "./explainer-links.ts";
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
  if (!access.enabled) {
    return (
      <section className="workbench-cover flex-1 items-center justify-center gap-2 text-fg-muted">
        <p role="status">{access.pending ? "Loading Explainers" : "Explainers are unavailable"}</p>
        {!access.pending && <Link {...closeExplainerLink()}>Back</Link>}
      </section>
    );
  }

  return (
    <ExplainersContent
      key={JSON.stringify([access.origin, access.accountId])}
      access={access}
      requested={requested}
      standalone={standalone}
    />
  );
}

function ExplainersContent({
  access,
  requested,
  standalone,
}: {
  access: ReturnType<typeof useExplainerAccess>;
  requested: string;
  standalone: boolean;
}) {
  const replica = useExplainerReplica(access);
  const navigate = useNavigate();
  const { remove, recover } = useExplainerDeletion(access);
  const [deleteTarget, setDeleteTarget] = useState<ExplainerSummary>();
  const [deleted, setDeleted] = useState<ExplainerSummary>();
  function restore(item: ExplainerSummary) {
    if (item.deletedAt == null) return;
    recover.mutate(
      { id: item.id, deletedAt: item.deletedAt },
      {
        onSuccess: () => setDeleted((notice) => (notice?.id === item.id ? undefined : notice)),
      },
    );
  }

  return (
    <section
      data-slot="explainers-view"
      className={cn("workbench-cover relative flex-1 pe-2 pb-2", standalone ? "ps-2" : "ps-3")}
    >
      {requested === EXPLAINER_LIST ? (
        <ExplainerList
          access={access}
          replica={replica}
          standalone={standalone}
          onDelete={setDeleteTarget}
          onRestore={restore}
          restoring={recover.isPending}
        />
      ) : (
        <ExplainerReader
          key={JSON.stringify([access.origin, access.accountId, requested])}
          id={requested}
          summary={replica?.rows.find(({ id }) => id === requested)}
          replica={replica}
          access={access}
          onDelete={setDeleteTarget}
          onRestore={restore}
          restoring={recover.isPending}
        />
      )}
      <ExplainerDeleteDialog
        target={deleteTarget}
        pending={remove.isPending}
        onClose={() => setDeleteTarget(undefined)}
        onDelete={({ id }) =>
          remove.mutate(id, {
            onSuccess: (item) => {
              setDeleteTarget(undefined);
              setDeleted(item);
              if (requested !== EXPLAINER_LIST) void navigate(explainerLink());
            },
          })
        }
      />
      {requested === EXPLAINER_LIST &&
        deleted &&
        replica?.rows.some((row) => row.id === deleted.id && row.deletedAt != null) && (
          <ExplainerUndoNotice
            item={deleted}
            pending={recover.isPending}
            onUndo={() => restore(deleted)}
          />
        )}
    </section>
  );
}
