import type { ExplainerSummary } from "@sigo/explainers/contract";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { cn } from "../../ui/index.ts";
import { usePageLocation } from "../shell/use-page-location.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { ExplainerDeleteDialog, ExplainerUndoNotice } from "./explainer-deletion.tsx";
import { useExplainerDeletion } from "./explainer-lifecycle.ts";
import { closeExplainerLink, EXPLAINER_LIST, explainerLink } from "./explainer-links.ts";
import { ExplainerList } from "./explainer-list.tsx";
import { ExplainerReader } from "./explainer-reader.tsx";
import { OwnerExplainersProvider, useOwnerExplainers } from "./owner-explainers.tsx";
import type { useExplainerReplica } from "./use-explainer-replica.ts";

export function ExplainersView({
  requested,
  followUpId,
  standalone = false,
}: {
  requested: string;
  followUpId?: string | undefined;
  standalone?: boolean;
}) {
  const owner = useOwnerExplainers();
  return owner ? (
    <ExplainersRoute requested={requested} followUpId={followUpId} standalone={standalone} />
  ) : (
    <OwnerExplainersProvider>
      <ExplainersRoute requested={requested} followUpId={followUpId} standalone={standalone} />
    </OwnerExplainersProvider>
  );
}

function ExplainersRoute({
  requested,
  followUpId,
  standalone,
}: {
  requested: string;
  followUpId?: string | undefined;
  standalone: boolean;
}) {
  const owner = useOwnerExplainers();
  if (!owner) return null;
  const { access, replica } = owner;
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
      replica={replica}
      requested={requested}
      followUpId={followUpId}
      standalone={standalone}
    />
  );
}

function ExplainersContent({
  access,
  replica,
  requested,
  followUpId,
  standalone,
}: {
  access: ReturnType<typeof useExplainerAccess>;
  replica: ReturnType<typeof useExplainerReplica>;
  requested: string;
  followUpId?: string | undefined;
  standalone: boolean;
}) {
  usePageLocation(
    "Explainers - Sigo",
    requested === EXPLAINER_LIST ? { kind: "explainer", explainerId: EXPLAINER_LIST } : undefined,
  );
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
          followUpId={followUpId}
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
            onClose={() => setDeleted(undefined)}
          />
        )}
    </section>
  );
}
