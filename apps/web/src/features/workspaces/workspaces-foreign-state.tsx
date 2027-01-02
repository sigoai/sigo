import { useStore } from "@sigo/state/react";
import { workspacesQueryKeys, type WorkspacesApi } from "@sigo/workspaces/headless";
import { onlineManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Layers } from "lucide-react";

import { Button } from "../../ui/index.ts";
import { WorkspaceNoAccessRequest } from "./workspace-no-access.tsx";
import { workspacesLink } from "./workspaces-links.ts";
import { WorkspacesLoading } from "./workspaces-status.tsx";

export function useAddressLookup(api: WorkspacesApi, address: string | undefined) {
  const online = useStore(
    {
      subscribe: (listener) => onlineManager.subscribe(listener),
      getState: () => onlineManager.isOnline(),
      getInitialState: () => onlineManager.isOnline(),
    },
    (value) => value,
  );
  const lookup = useQuery({
    ...api.utils.resolveAddress.queryOptions({ input: { address: address ?? "" } }),
    enabled: !!address && online,
    gcTime: 0,
    // While someone joins or changes a role, the Service answers for a moment as if the Workspace were not there.
    retry: 1,
    refetchOnWindowFocus: "always",
  });
  return { lookup, offline: !online || lookup.isPaused };
}

export function WorkspacesForeignLink({
  api,
  lookup,
  offline,
}: {
  api: WorkspacesApi;
  lookup: ReturnType<typeof useAddressLookup>["lookup"];
  offline: boolean;
}) {
  const queryClient = useQueryClient();
  if (offline) return <WorkspaceAddressUnavailable offline />;
  if (lookup.isError) return <WorkspaceAddressUnavailable retry={() => void lookup.refetch()} />;
  if (lookup.data?.kind === "missing") return <WorkspaceAddressUnavailable />;
  if (lookup.data?.kind !== "request") return <WorkspacesLoading />;
  const { workspaceId } = lookup.data;
  return (
    <WorkspaceNoAccessRequest
      key={workspaceId}
      api={api}
      target={{ kind: "workspace", workspaceId }}
      onAccessGranted={() => {
        void queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) });
        void lookup.refetch();
      }}
    />
  );
}

export function WorkspaceAddressUnavailable({
  offline,
  retry,
}: {
  offline?: boolean;
  retry?: () => void;
}) {
  const navigate = useNavigate();
  const title = offline
    ? "Connect to open this Workspace"
    : retry
      ? "Could not check this address"
      : "This Workspace does not exist";
  const hint = offline
    ? "This computer has no copy of this Workspace. Connect to the internet and try again."
    : retry
      ? "Check your connection and try again."
      : "Check the address or choose one of your Workspaces.";
  return (
    <div data-slot="workspaces-view" className="workspaces-view flex-1">
      <main
        aria-label="Workspace"
        className="ring-hairline m-1 flex min-h-0 max-w-none flex-1 flex-col overflow-hidden rounded-card bg-surface-pane p-0 ring-line"
      >
        <header
          data-slot="workspace-header"
          className="flex h-11 flex-none items-center gap-2 px-3.5 text-body-lg font-semibold"
        >
          <Layers aria-hidden="true" className="size-4 text-fg-subtle" />
          Workspace
        </header>
        <section
          aria-labelledby="workspace-address-title"
          className="flex flex-1 flex-col items-center justify-center px-6 pb-18 text-center"
        >
          <h1 id="workspace-address-title" className="m-0 text-title-lg font-semibold text-fg">
            {title}
          </h1>
          <p className="m-0 mt-1.5 max-w-[44ch] text-body text-fg-muted">{hint}</p>
          <div className="mt-5 flex gap-2">
            {retry && (
              <Button variant="secondary" onClick={retry}>
                Try again
              </Button>
            )}
            <Button
              variant="primary"
              className="h-8 rounded-capsule px-3.5 font-medium"
              onClick={() => void navigate(workspacesLink())}
            >
              Go to Workspaces
            </Button>
          </div>
        </section>
      </main>
    </div>
  );
}
