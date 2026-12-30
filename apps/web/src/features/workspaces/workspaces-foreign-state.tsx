import type { AccessRequestTarget } from "@sigo/workspaces/contract";
import { workspacesQueryKeys, type WorkspacesApi } from "@sigo/workspaces/headless";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "../../ui/index.ts";
import { useAccountScope } from "../account/account-transport.ts";
import { useWorkspacesForeignLinks } from "./use-workspaces-foreign-links.ts";
import { WorkspaceNoAccessRequest } from "./workspace-no-access.tsx";
import type { LinkedWorkspaceResource } from "./workspaces-links.ts";
import { WorkspacesLoading } from "./workspaces-status.tsx";

export function WorkspacesForeignProjectError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div data-slot="workspaces-view" className="workspaces-view">
      <section className="flex min-h-0 flex-1 items-center justify-center gap-3 text-body">
        <span role="status">Could not load this Project.</span>
        <Button variant="secondary" onClick={onRetry}>
          Retry
        </Button>
      </section>
    </div>
  );
}

export function WorkspacesForeignLoading() {
  return (
    <div data-slot="workspaces-view" className="workspaces-view">
      <section className="ring-hairline mr-2 mb-2 ml-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel bg-surface-card text-body text-fg-muted shadow-rest ring-line-hair">
        <WorkspacesLoading />
      </section>
    </div>
  );
}

export function WorkspacesForeignLink({
  api,
  requested,
  resource,
}: {
  readonly api: WorkspacesApi;
  readonly requested: string;
  readonly resource: LinkedWorkspaceResource | undefined;
}) {
  const { service } = useAccountScope();
  const queryClient = useQueryClient();
  const {
    foreignTaskKey,
    foreignProjectKey,
    foreignProjectErrorKey,
    foreignTaskCheckedKey,
    foreignProjectCheckedKey,
    retryForeignProject,
  } = useWorkspacesForeignLinks({
    requested,
    resource,
    isForeignLink: true,
    service,
  });

  if (foreignProjectKey && foreignProjectErrorKey === foreignProjectKey) {
    return <WorkspacesForeignProjectError onRetry={retryForeignProject} />;
  }
  if (
    (foreignTaskKey && foreignTaskCheckedKey !== foreignTaskKey) ||
    (foreignProjectKey && foreignProjectCheckedKey !== foreignProjectKey)
  ) {
    return <WorkspacesForeignLoading />;
  }
  const target: AccessRequestTarget =
    resource && resource.kind !== "project"
      ? { kind: resource.kind, workspaceId: requested, resourceId: resource.id }
      : { kind: "workspace", workspaceId: requested };
  return (
    <WorkspaceNoAccessRequest
      api={api}
      target={target}
      onAccessGranted={() => {
        void queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) });
        void queryClient.invalidateQueries({
          queryKey: workspacesQueryKeys.detail(api.origin, requested),
        });
      }}
    />
  );
}
