import type { Workspace, WorkspaceMember } from "@sigo/workspaces/contract";
import { workspacesQueryKeys } from "@sigo/workspaces/headless";
import type { WorkspacesApi } from "@sigo/workspaces/headless";
import type { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { WorkspaceMentionNavigationProvider } from "../documents/index.ts";
import { WorkspaceTasksSyncProvider } from "../tasks/index.ts";

export function WorkspacesTasksSyncGate({
  workspace,
  members,
  taskCreationEnabled,
  linkedLabelId,
  linkedStatusId,
  api,
  queryClient,
  onRoleChanged,
  onManageLabels,
  children,
}: {
  readonly workspace: Workspace | undefined;
  readonly members: readonly WorkspaceMember[];
  readonly taskCreationEnabled: boolean;
  readonly linkedLabelId: string | undefined;
  readonly linkedStatusId: string | undefined;
  readonly api: WorkspacesApi;
  readonly queryClient: QueryClient;
  readonly onManageLabels: () => void;
  readonly onRoleChanged: (role: Workspace["role"]) => void;
  readonly children: ReactNode;
}) {
  return (
    <WorkspaceTasksSyncProvider
      workspace={workspace}
      members={members}
      taskCreationEnabled={taskCreationEnabled}
      linkedLabelId={linkedLabelId}
      linkedStatusId={linkedStatusId}
      onRoleChanged={onRoleChanged}
      onManageLabels={onManageLabels}
      onAccessRevoked={() => {
        void queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) });
        if (workspace) {
          void queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.detail(api.origin, workspace.id),
          });
        }
      }}
    >
      <WorkspaceMentionNavigationProvider workspaceId={workspace?.id}>
        {children}
      </WorkspaceMentionNavigationProvider>
    </WorkspaceTasksSyncProvider>
  );
}
