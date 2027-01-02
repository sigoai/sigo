import type { SharedExplainerSummary } from "@sigo/explainers/contract";
import { Link } from "@tanstack/react-router";

import { Button } from "../../ui/index.ts";
import { useLinkedWorkspaces } from "../workspaces/use-known-workspaces.ts";
import { workspaceExplainersLink } from "../workspaces/workspaces-links.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { ExplainerThumbnail } from "./explainer-discovery.tsx";
import { useSharedExplainers } from "./use-explainer-sharing.ts";

function SharedCard({
  item,
  address,
  access,
}: {
  item: SharedExplainerSummary;
  address: string;
  access: ReturnType<typeof useExplainerAccess>;
}) {
  return (
    <li className="min-w-0">
      <Link
        {...workspaceExplainersLink(address, item.entryId)}
        className="group block rounded-card text-fg no-underline focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
      >
        <ExplainerThumbnail
          item={{
            id: item.entryId,
            title: item.title,
            version: item.version,
            thumbnail: item.thumbnail,
          }}
          access={access}
          workspaceId={item.workspaceId}
        />
        <span className="block truncate px-0.5 pt-3 text-body-lg font-semibold">{item.title}</span>
        <span className="mt-0.5 block truncate px-0.5 text-label text-fg-muted">
          {item.formerMember
            ? `by ${item.authorName}, former member`
            : `By ${item.authorName} · v${item.version}`}
        </span>
      </Link>
    </li>
  );
}

export function WorkspaceExplainerList({
  access,
  workspaceId,
}: {
  access: ReturnType<typeof useExplainerAccess>;
  workspaceId?: string;
}) {
  const query = useSharedExplainers(access, workspaceId);
  const workspaces = useLinkedWorkspaces();
  const retry = () => {
    void query.refetch();
    if (workspaces.query.isError) void workspaces.query.refetch();
  };
  if (query.fetchStatus === "paused")
    return <p role="status">Shared Explainers are unavailable offline.</p>;
  if (query.isError || (!workspaces.list && workspaces.query.isError)) {
    return (
      <div>
        <p role="alert">Could not load shared Explainers.</p>
        <Button type="button" size="small" variant="secondary" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }
  if (query.isPending || !workspaces.list) return <p role="status">Loading shared Explainers</p>;
  if (query.data.items.length === 0) {
    return (
      <p className="grid min-h-full place-content-center text-center text-fg-muted">
        {workspaceId ? "No Explainers shared in this Workspace" : "No Explainers shared with you"}
      </p>
    );
  }
  return (
    <ul
      aria-label={workspaceId ? "Workspace Explainers" : "Shared with me"}
      className="m-0 grid list-none grid-cols-1 gap-x-section-gap gap-y-explainer-grid-row-gap p-0 @min-[36rem]:grid-cols-2 @min-[55rem]:grid-cols-3"
    >
      {query.data.items.map((item) => {
        const address = workspaces.list?.find(({ id }) => id === item.workspaceId)?.address;
        return (
          address && <SharedCard key={item.entryId} item={item} address={address} access={access} />
        );
      })}
    </ul>
  );
}
