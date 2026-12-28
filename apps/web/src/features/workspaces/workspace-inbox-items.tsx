import {
  WORKSPACE_ERROR_CODES,
  type AcceptInvitationOutput,
  type AccountNotification,
  type Workspace,
  type WorkspaceInboxAccessRequestItem,
  type WorkspaceInboxItem,
  type WorkspaceInboxMention,
  type WorkspaceInboxOwnershipTransferItem,
  type WorkspaceInviteRole,
  type TransferAcceptedNotification,
  type TransferDeclinedNotification,
} from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  workspacesQueryKeys,
  useAcceptInvitation,
  useApproveAccessRequest,
  useDeclineAccessRequest,
  useDeclineInvitation,
  useMarkNotificationRead,
  useWorkspaceInbox,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { toast } from "../../ui/index.ts";
import { explainerLink } from "../explainers/explainer-links.ts";
import { settingsLink } from "../settings/settings-links.ts";
import {
  EMPTY_ACCOUNT_NOTIFICATIONS,
  EMPTY_WORKSPACE_INBOX_ITEMS,
  WorkspaceInboxItemRow,
  WorkspaceNotificationRow,
} from "./workspace-inbox-rows.tsx";
import {
  ReceiveTransferDialog,
  TransferOutcomeDialog,
} from "./workspace-transfer-receive-dialog.tsx";
import { useWorkspacesApi } from "./workspaces-api.ts";
import { workspacesLink } from "./workspaces-links.ts";

export {
  EMPTY_ACCOUNT_NOTIFICATIONS,
  EMPTY_WORKSPACE_INBOX_ITEMS,
  WorkspaceInboxItemRow,
  WorkspaceNotificationRow,
  workspaceInboxItemElementId,
  workspaceInboxItemTitle,
  workspaceNotificationTitle,
  type WorkspaceInboxItemRowProps,
  type WorkspaceNotificationRowProps,
} from "./workspace-inbox-rows.tsx";

// Account-level Workspace Inbox items (`DeskInboxWorkspaceItems`, decision 0105, ADR-0052, SIGO-586, SIGO-589, SIGO-591).
// Actionable items render in Inbox `Needs you` (invitations, access requests, and ownership transfers).
// Informational notifications render as single lines in Inbox `Done` and clear when read.

const NO_MENTIONS: readonly WorkspaceInboxMention[] = [];

export interface AccountWorkspaceInboxState {
  readonly api: WorkspacesApi | undefined;
  readonly items: readonly WorkspaceInboxItem[];
  readonly notifications: readonly AccountNotification[];
  /** Who waits on each Task, the longest wait first. Undefined until the Inbox was read. */
  readonly mentions: readonly WorkspaceInboxMention[] | undefined;
}

/**
 * Loads account-level Workspace Inbox items and unread informational notifications while signed in.
 * Refreshes on window focus (including Desktop and multi-window focus) and polls every 60 seconds (ADR-0052).
 */
export function useAccountWorkspaceInbox(enabled = true): AccountWorkspaceInboxState {
  const api = useWorkspacesApi();
  const queryClient = useQueryClient();
  const origin = api?.origin;
  const query = useWorkspaceInbox(api, { enabled });

  useEffect(() => {
    if (!enabled || !origin || typeof window === "undefined") return;
    const key = workspacesQueryKeys.inbox(origin);
    function onFocus() {
      if (document.visibilityState !== "visible") return;
      if (queryClient.isFetching({ queryKey: key }) > 0) return;
      void queryClient.invalidateQueries({ queryKey: key, refetchType: "active" });
    }
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [enabled, origin, queryClient]);

  return {
    api,
    items: query.data?.items ?? EMPTY_WORKSPACE_INBOX_ITEMS,
    notifications: query.data?.notifications ?? EMPTY_ACCOUNT_NOTIFICATIONS,
    mentions: query.data && (query.data.mentions ?? NO_MENTIONS),
  };
}

function accessRequestActionError(
  error: unknown,
  action: "approve" | "decline",
  requesterName: string,
): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.accessRequestAlreadyDecided:
    case WORKSPACE_ERROR_CODES.notFound:
      return "This request was already handled.";
    case WORKSPACE_ERROR_CODES.ownerOnly:
    case WORKSPACE_ERROR_CODES.guestReadOnly:
      return "You no longer have permission to handle requests for this Workspace.";
    case WORKSPACE_ERROR_CODES.joinLimitReached:
      return `${requesterName} needs to upgrade to join as a Member.`;
    default:
      return action === "approve"
        ? `Could not approve ${requesterName}’s request.`
        : `Could not decline ${requesterName}’s request.`;
  }
}

function isStaleAccessRequestError(error: unknown): boolean {
  const code = workspaceErrorCode(error);
  return (
    code === WORKSPACE_ERROR_CODES.accessRequestAlreadyDecided ||
    code === WORKSPACE_ERROR_CODES.notFound ||
    code === WORKSPACE_ERROR_CODES.ownerOnly ||
    code === WORKSPACE_ERROR_CODES.guestReadOnly
  );
}

function invitationActionError(error: unknown, action: "join" | "decline"): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.joinLimitReached:
      return "You have reached your plan limit for joining Workspaces as a Member.";
    case WORKSPACE_ERROR_CODES.invitationExpired:
      return "This invitation expired.";
    case WORKSPACE_ERROR_CODES.invitationRevoked:
    case WORKSPACE_ERROR_CODES.invitationAlreadyAccepted:
    case WORKSPACE_ERROR_CODES.notFound:
      return "This invitation is no longer valid.";
    default:
      return action === "join"
        ? "Could not join this Workspace. Try again."
        : "Could not decline this invitation. Try again.";
  }
}

function isStaleInvitationError(error: unknown): boolean {
  const code = workspaceErrorCode(error);
  return (
    code === WORKSPACE_ERROR_CODES.invitationExpired ||
    code === WORKSPACE_ERROR_CODES.invitationRevoked ||
    code === WORKSPACE_ERROR_CODES.invitationAlreadyAccepted ||
    code === WORKSPACE_ERROR_CODES.notFound ||
    code === WORKSPACE_ERROR_CODES.joinLimitReached
  );
}

async function runInvitationJoin(options: {
  readonly invitationId: string;
  readonly accept: (input: { invitationId: string }) => Promise<AcceptInvitationOutput>;
  readonly onJoined: (workspace: Workspace) => void;
  readonly onStale: () => void;
  readonly onDone: () => void;
}): Promise<void> {
  try {
    const { workspace } = await options.accept({ invitationId: options.invitationId });
    toast.success(`Welcome to ${workspace.name}`);
    options.onJoined(workspace);
  } catch (error) {
    toast.error(invitationActionError(error, "join"));
    if (isStaleInvitationError(error)) options.onStale();
  } finally {
    options.onDone();
  }
}

async function runInvitationDecline(options: {
  readonly invitationId: string;
  readonly decline: (input: { invitationId: string }) => Promise<unknown>;
  readonly onStale: () => void;
  readonly onDone: () => void;
}): Promise<void> {
  try {
    await options.decline({ invitationId: options.invitationId });
  } catch (error) {
    toast.error(invitationActionError(error, "decline"));
    if (isStaleInvitationError(error)) options.onStale();
  } finally {
    options.onDone();
  }
}

async function runAccessRequestApprove(options: {
  readonly item: WorkspaceInboxAccessRequestItem;
  readonly role: WorkspaceInviteRole;
  readonly approve: (input: {
    id: string;
    requestId: string;
    role: WorkspaceInviteRole;
  }) => Promise<unknown>;
  readonly onStale: () => void;
  readonly onDone: () => void;
}): Promise<void> {
  try {
    await options.approve({
      id: options.item.workspace.id,
      requestId: options.item.id,
      role: options.role,
    });
    toast.success(`Added ${options.item.requester.name} to ${options.item.workspace.name}`);
  } catch (error) {
    toast.error(accessRequestActionError(error, "approve", options.item.requester.name));
    if (isStaleAccessRequestError(error)) options.onStale();
  } finally {
    options.onDone();
  }
}

async function runAccessRequestDecline(options: {
  readonly item: WorkspaceInboxAccessRequestItem;
  readonly decline: (input: { id: string; requestId: string }) => Promise<unknown>;
  readonly onStale: () => void;
  readonly onDone: () => void;
}): Promise<void> {
  try {
    await options.decline({ id: options.item.workspace.id, requestId: options.item.id });
    toast(`Declined ${options.item.requester.name}’s request`);
  } catch (error) {
    toast.error(accessRequestActionError(error, "decline", options.item.requester.name));
    if (isStaleAccessRequestError(error)) options.onStale();
  } finally {
    options.onDone();
  }
}

/** Actionable Workspace items in Inbox `Needs you`, wired to the Workspace API mutations. */
export function WorkspaceInboxNeedsYouRows({
  api,
  items,
  now,
}: {
  readonly api: WorkspacesApi;
  readonly items: readonly WorkspaceInboxItem[];
  readonly now: number;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const acceptInvitation = useAcceptInvitation(api);
  const declineInvitation = useDeclineInvitation(api);
  const approveAccessRequest = useApproveAccessRequest(api);
  const declineAccessRequest = useDeclineAccessRequest(api);
  const [pendingId, setPendingId] = useState<string | undefined>(undefined);
  const [requestRoles, setRequestRoles] = useState<Record<string, WorkspaceInviteRole>>({});
  const [activeTransfer, setActiveTransfer] = useState<
    WorkspaceInboxOwnershipTransferItem | undefined
  >(undefined);

  function refreshInbox() {
    void queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.inbox(api.origin) });
  }

  function handleJoin(invitationId: string) {
    if (pendingId !== undefined) return;
    setPendingId(invitationId);
    void runInvitationJoin({
      invitationId,
      accept: (input) => acceptInvitation.mutateAsync(input),
      onJoined: (workspace) => {
        void navigate(workspacesLink(workspace.id));
      },
      onStale: refreshInbox,
      onDone: () => {
        setPendingId((current) => (current === invitationId ? undefined : current));
      },
    });
  }

  function handleDecline(invitationId: string) {
    if (pendingId !== undefined) return;
    setPendingId(invitationId);
    void runInvitationDecline({
      invitationId,
      decline: (input) => declineInvitation.mutateAsync(input),
      onStale: refreshInbox,
      onDone: () => {
        setPendingId((current) => (current === invitationId ? undefined : current));
      },
    });
  }

  function handleApproveRequest(item: WorkspaceInboxAccessRequestItem, role: WorkspaceInviteRole) {
    if (pendingId !== undefined) return;
    setPendingId(item.id);
    void runAccessRequestApprove({
      item,
      role,
      approve: (input) => approveAccessRequest.mutateAsync(input),
      onStale: refreshInbox,
      onDone: () => {
        setPendingId((current) => (current === item.id ? undefined : current));
      },
    });
  }

  function handleDeclineRequest(item: WorkspaceInboxAccessRequestItem) {
    if (pendingId !== undefined) return;
    setPendingId(item.id);
    void runAccessRequestDecline({
      item,
      decline: (input) => declineAccessRequest.mutateAsync(input),
      onStale: refreshInbox,
      onDone: () => {
        setPendingId((current) => (current === item.id ? undefined : current));
      },
    });
  }

  function handleUpgrade() {
    void navigate(settingsLink("plan"));
  }

  return (
    <>
      {items.map((item) => (
        <WorkspaceInboxItemRow
          key={`workspace-item:${item.kind}:${item.id}`}
          item={item}
          now={now}
          pending={pendingId === item.id}
          requestRole={requestRoles[item.id] ?? "member"}
          onJoin={handleJoin}
          onDecline={handleDecline}
          onUpgrade={handleUpgrade}
          onChangeRequestRole={(requestId, role) =>
            setRequestRoles((current) => ({ ...current, [requestId]: role }))
          }
          onApproveRequest={handleApproveRequest}
          onDeclineRequest={handleDeclineRequest}
          onOpenTransfer={setActiveTransfer}
        />
      ))}
      {activeTransfer && (
        <ReceiveTransferDialog
          api={api}
          item={activeTransfer}
          open
          onOpenChange={(open) => {
            if (!open) setActiveTransfer(undefined);
          }}
          onAccepted={(workspace) => {
            void navigate(workspacesLink(workspace.id));
          }}
          onUpgrade={handleUpgrade}
          onStale={refreshInbox}
        />
      )}
    </>
  );
}

/** Informational Workspace notifications in Inbox `Done`, cleared immediately when read. */
export function WorkspaceInboxDoneRows({
  api,
  notifications,
  now,
}: {
  readonly api: WorkspacesApi;
  readonly notifications: readonly AccountNotification[];
  readonly now: number;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const markRead = useMarkNotificationRead(api);
  const [activeOutcome, setActiveOutcome] = useState<
    TransferAcceptedNotification | TransferDeclinedNotification | undefined
  >(undefined);

  function markNotificationRead(notificationId: string) {
    markRead.mutate(
      { notificationId },
      {
        onError: () => {
          toast.error("Could not mark notification as read. Try again.");
        },
      },
    );
  }

  function handleRead(notification: AccountNotification) {
    if (notification.kind === "transfer_accepted" || notification.kind === "transfer_declined") {
      setActiveOutcome(notification);
      return;
    }
    markNotificationRead(notification.id);
    if (notification.kind === "explainer_public_removed") {
      void navigate(explainerLink(notification.explainerId));
      return;
    }
    if (
      notification.kind === "invitation_accepted" ||
      notification.kind === "access_request_approved"
    ) {
      void queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) });
      void navigate(workspacesLink(notification.workspace.id));
    }
  }

  return (
    <>
      {notifications.map((notification) => (
        <WorkspaceNotificationRow
          key={`workspace-notification:${notification.id}`}
          notification={notification}
          now={now}
          onRead={handleRead}
        />
      ))}
      {activeOutcome && (
        <TransferOutcomeDialog
          notification={activeOutcome}
          open
          onOpenChange={(open) => {
            if (!open) {
              markNotificationRead(activeOutcome.id);
              setActiveOutcome(undefined);
            }
          }}
        />
      )}
    </>
  );
}
