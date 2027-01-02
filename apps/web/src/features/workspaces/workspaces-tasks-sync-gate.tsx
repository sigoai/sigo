import type { Workspace, WorkspaceMember } from "@sigo/workspaces/contract";
import { workspacesQueryKeys } from "@sigo/workspaces/headless";
import type { WorkspacesApi } from "@sigo/workspaces/headless";
import type { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { WorkspaceMentionNavigationProvider } from "../documents/index.ts";
import { WorkspaceTasksSyncProvider, type TaskViewLink } from "../tasks/index.ts";

export function WorkspacesTasksSyncGate({
  workspace,
  members,
  taskCreationEnabled,
  viewLink,
  openTaskKey,
  api,
  queryClient,
  onRoleChanged,
  onManageLabels,
  children,
}: {
  readonly workspace: Workspace | undefined;
  readonly members: readonly WorkspaceMember[];
  readonly taskCreationEnabled: boolean;
  readonly viewLink: TaskViewLink | undefined;
  readonly openTaskKey: string | undefined;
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
      viewLink={viewLink}
      onRosterUpdated={() => {
        if (workspace) {
          void queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.members(api.origin, workspace.id),
          });
        }
      }}
      openTaskKey={openTaskKey}
      onRoleChanged={onRoleChanged}
      onManageLabels={onManageLabels}
      onAccessRevoked={(reason) => {
        if (reason === "member_paused")
          void queryClient.invalidateQueries({ queryKey: ["service", api.origin, "lark-access"] });
        void queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) });
        if (workspace) {
          void queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.detail(api.origin, workspace.id),
          });
        }
      }}
    >
      <WorkspaceMentionNavigationProvider address={workspace?.address}>
        {children}
      </WorkspaceMentionNavigationProvider>
    </WorkspaceTasksSyncProvider>
  );
}
