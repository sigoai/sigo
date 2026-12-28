import type { Workspace } from "@sigo/workspaces/contract";
import { useWorkspaces, type WorkspacesApi } from "@sigo/workspaces/headless";

import { NewWorkspaceDialog } from "./new-workspace-dialog.tsx";
import { useKnownWorkspaces } from "./use-known-workspaces.ts";
import { useWorkspacesApi } from "./workspaces-api.ts";

interface NewWorkspacePageProps {
  /** Its tab is in front. */
  readonly active: boolean;
  readonly onClose: () => void;
  readonly onCreated: (workspace: Workspace) => void;
}

/** New Workspace over the native window of Desktop, opened by the `+` of the native list. */
export function NewWorkspacePage(props: NewWorkspacePageProps) {
  const api = useWorkspacesApi();
  return api ? <SignedInNewWorkspace api={api} {...props} /> : null;
}

function SignedInNewWorkspace({
  api,
  active,
  onClose,
  onCreated,
}: NewWorkspacePageProps & { readonly api: WorkspacesApi }) {
  const { list } = useKnownWorkspaces(api, useWorkspaces(api));
  return (
    <NewWorkspaceDialog
      api={api}
      workspaces={list}
      open={active}
      closeOnRouteChange={false}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onCreated={onCreated}
    />
  );
}
