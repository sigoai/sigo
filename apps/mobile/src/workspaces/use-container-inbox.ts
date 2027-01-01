import {
  readWorkspaceInboxWaiting,
  type AccountNotification,
  type Workspace,
  type WorkspaceInboxItem,
} from "@sigo/workspaces/contract";
import {
  useAcceptInvitation,
  useAcceptWorkspaceTransfer,
  useApproveAccessRequest,
  useDeclineAccessRequest,
  useDeclineInvitation,
  useDeclineWorkspaceTransfer,
  useMarkNotificationRead,
  useWorkspaceInbox,
  useWorkspaces,
} from "@sigo/workspaces/headless";
// Container inbox integration for Home: shared-container invitations, access requests, transfers, and removals.
import { useEffect, useEffectEvent } from "react";
import { Alert } from "react-native";

import type { WorkspaceInboxHandlers } from "../inbox/inbox-workspace-rows.tsx";
import { taskWaiting } from "./task-waiting.ts";
import type { MobileWorkspaceJoinTarget } from "./workspace-join-state.ts";
import { clearStaleWorkspacePresented } from "./workspace-notifications.ts";
import { mobileWorkspacesApi } from "./workspaces-api.ts";

const EMPTY_ITEMS: readonly WorkspaceInboxItem[] = [];
const EMPTY_NOTIFICATIONS: readonly AccountNotification[] = [];

export function useContainerInbox({
  service,
  active,
  now,
  activeContainer,
  onJoined,
  onOpenTask,
  onOpenJoin,
  onRemoved,
}: {
  readonly service: URL;
  readonly active: boolean;
  readonly now: number;
  readonly activeContainer: { readonly id: string; readonly name: string } | undefined;
  readonly onJoined: ((container: Workspace) => void) | undefined;
  readonly onOpenTask?: WorkspaceInboxHandlers["onOpenTask"];
  readonly onOpenJoin: ((target: MobileWorkspaceJoinTarget) => void) | undefined;
  readonly onRemoved: ((containerName: string) => void) | undefined;
}) {
  const api = mobileWorkspacesApi(service);
  const inbox = useWorkspaceInbox(api, { enabled: active });
  const reconcile = useEffectEvent(() => {
    if (!active || !inbox.isFetchedAfterMount || !inbox.isSuccess || inbox.isFetching) return;
    void clearStaleWorkspacePresented(service, inbox.data).catch(() => undefined);
  });
  useEffect(() => {
    reconcile();
  }, [inbox.dataUpdatedAt]);
  const containers = useWorkspaces(api);
  const acceptInvitation = useAcceptInvitation(api);
  const declineInvitation = useDeclineInvitation(api);
  const approveAccessRequest = useApproveAccessRequest(api);
  const declineAccessRequest = useDeclineAccessRequest(api);
  const acceptTransfer = useAcceptWorkspaceTransfer(api);
  const declineTransfer = useDeclineWorkspaceTransfer(api);
  const markNotificationRead = useMarkNotificationRead(api);
  const items = inbox.data?.items ?? EMPTY_ITEMS;
  const notifications = inbox.data?.notifications ?? EMPTY_NOTIFICATIONS;

  // Detect removal while a Workspace is active on iOS: switch immediately to IOSWorkspaceJoin `removed` state.
  const reportWorkspaceRemoved = useEffectEvent((workspaceName: string) => {
    onRemoved?.(workspaceName);
  });
  useEffect(() => {
    if (!activeContainer) return;
    const removedNotification = notifications.find(
      (item) => item.kind === "removed_from_workspace" && item.workspace.id === activeContainer.id,
    );
    if (removedNotification?.kind === "removed_from_workspace") {
      reportWorkspaceRemoved(removedNotification.workspace.name);
      return;
    }
    if (
      containers.data &&
      !containers.isFetching &&
      !containers.data.some((workspace) => workspace.id === activeContainer.id)
    ) {
      reportWorkspaceRemoved(activeContainer.name);
    }
  }, [activeContainer, notifications, containers.data, containers.isFetching]);
  const handlers: WorkspaceInboxHandlers = {
    now,
    onOpenTask,
    onOpenInvitation: (item) =>
      onOpenJoin?.({
        kind: "invitationId",
        invitationId: item.id,
        workspaceId: item.workspace.id,
        workspaceName: item.workspace.name,
        fallback: item,
      }),
    onAcceptInvitation: async (item) => {
      const result = await acceptInvitation.mutateAsync({ invitationId: item.id });
      onJoined?.(result.workspace);
    },
    onDeclineInvitation: async (item) => {
      await declineInvitation.mutateAsync({ invitationId: item.id });
    },
    onApproveAccessRequest: async (item, role) => {
      await approveAccessRequest.mutateAsync({
        id: item.workspace.id,
        requestId: item.id,
        role,
      });
    },
    onDeclineAccessRequest: async (item) => {
      await declineAccessRequest.mutateAsync({
        id: item.workspace.id,
        requestId: item.id,
      });
    },
    onAcceptTransfer: async (item) => {
      const result = await acceptTransfer.mutateAsync({
        id: item.workspace.id,
        transferId: item.id,
      });
      onJoined?.(result.workspace);
    },
    onDeclineTransfer: async (item) => {
      await declineTransfer.mutateAsync({
        id: item.workspace.id,
        transferId: item.id,
      });
    },
    onMarkNotificationRead: (notification) => {
      markNotificationRead.mutate(
        { notificationId: notification.id },
        {
          onError: () =>
            Alert.alert("Could not mark this as read", "Check your connection and try again."),
        },
      );
    },
    onOpenRemoved: (workspaceName) => {
      onOpenJoin?.({ kind: "removed", workspaceName });
    },
  };

  return {
    items,
    waiting: taskWaiting(inbox.data ? readWorkspaceInboxWaiting(inbox.data) : []),
    notifications,
    handlers,
    refetch: () => void inbox.refetch(),
  };
}
