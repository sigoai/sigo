import {
  WORKSPACE_ERROR_CODES,
  type AcceptInvitationOutput,
  type AccountNotification,
  type Workspace,
  type WorkspaceColor,
  type WorkspaceInboxAccessRequestItem,
  type WorkspaceInboxItem,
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
import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  InitialTile,
  StatusDot,
  toast,
  UnreadTitle,
  type InitialTileTone,
} from "../../ui/index.ts";
import { settingsLink } from "../settings/settings-links.ts";
import { ROLE_LABEL } from "../workspaces/workspace-members.ts";
import {
  ReceiveTransferDialog,
  TransferOutcomeDialog,
} from "../workspaces/workspace-transfer-receive-dialog.tsx";
import { useWorkspacesApi } from "../workspaces/workspaces-api.ts";
import { workspacesLink } from "../workspaces/workspaces-links.ts";

// Account-level Workspace Inbox items (`DeskInboxWorkspaceItems`, decision 0105, ADR-0052, SIGO-586, SIGO-589, SIGO-591).
// Actionable items render in Inbox `Needs you` (invitations, access requests, and ownership transfers).
// Informational notifications render as single lines in Inbox `Done` and clear when read.

export const EMPTY_WORKSPACE_INBOX_ITEMS: readonly WorkspaceInboxItem[] = [];
export const EMPTY_ACCOUNT_NOTIFICATIONS: readonly AccountNotification[] = [];

const WORKSPACE_COLOR_TONE: Record<WorkspaceColor, InitialTileTone> = {
  "tile-1": 1,
  "tile-2": 2,
  "tile-3": 3,
  "tile-4": 4,
};

function workspaceColorTone(color: WorkspaceColor): InitialTileTone {
  return WORKSPACE_COLOR_TONE[color];
}

function elapsed(since: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

export function workspaceInboxItemTitle(item: WorkspaceInboxItem): string {
  switch (item.kind) {
    case "invitation":
      return `${item.inviterName} invited you to ${item.workspace.name}`;
    case "access_request":
      return `${item.requester.name} asked to join ${item.workspace.name}`;
    case "ownership_transfer":
      return `${item.fromName} wants you to own ${item.workspace.name}`;
  }
}

export function workspaceNotificationTitle(notification: AccountNotification): string {
  switch (notification.kind) {
    case "invitation_accepted":
      return `${notification.actorName} joined ${notification.workspace.name}`;
    case "removed_from_workspace":
      return `You were removed from ${notification.workspace.name}`;
    case "access_request_approved":
      return `${notification.actorName} approved your request`;
    case "access_request_declined":
      return `${notification.actorName} declined your request`;
    case "transfer_accepted":
      return `${notification.actorName} is now the Owner of ${notification.workspace.name}`;
    case "transfer_declined":
      return `${notification.actorName} declined ownership of ${notification.workspace.name}`;
  }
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

export interface AccountWorkspaceInboxState {
  readonly api: WorkspacesApi | undefined;
  readonly items: readonly WorkspaceInboxItem[];
  readonly notifications: readonly AccountNotification[];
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
  };
}

export interface WorkspaceInboxItemRowProps {
  readonly item: WorkspaceInboxItem;
  readonly now: number;
  readonly pending: boolean;
  readonly requestRole?: WorkspaceInviteRole;
  readonly onJoin: (invitationId: string) => void;
  readonly onDecline: (invitationId: string) => void;
  readonly onUpgrade: () => void;
  readonly onChangeRequestRole?: (requestId: string, role: WorkspaceInviteRole) => void;
  readonly onApproveRequest?: (
    item: WorkspaceInboxAccessRequestItem,
    role: WorkspaceInviteRole,
  ) => void;
  readonly onDeclineRequest?: (item: WorkspaceInboxAccessRequestItem) => void;
  readonly onOpenTransfer?: (item: WorkspaceInboxOwnershipTransferItem) => void;
}

/** Pure presentational row for an actionable Workspace item in Inbox `Needs you` (`DeskInboxWorkspaceItems`). */
export function WorkspaceInboxItemRow({
  item,
  now,
  pending,
  requestRole = "member",
  onJoin,
  onDecline,
  onUpgrade,
  onChangeRequestRole,
  onApproveRequest,
  onDeclineRequest,
  onOpenTransfer,
}: WorkspaceInboxItemRowProps) {
  const title = workspaceInboxItemTitle(item);
  const time = elapsed(item.createdAt, now);

  switch (item.kind) {
    case "ownership_transfer":
      return (
        <article
          aria-label={title}
          data-slot="inbox-workspace-item"
          data-kind={item.kind}
          data-workspace-id={item.workspace.id}
          data-transfer-id={item.id}
          className="flex flex-col rounded-row"
        >
          <button
            type="button"
            title={title}
            disabled={pending}
            onClick={() => onOpenTransfer?.(item)}
            className="flex min-h-7.5 w-full min-w-0 cursor-pointer items-start gap-2 rounded-row border-0 bg-transparent px-2 py-1.5 text-left text-body text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50"
          >
            <InitialTile
              name={item.workspace.name}
              tone={workspaceColorTone(item.workspace.color)}
              size="xs"
              className="mt-px"
            />
            <span
              data-slot="inbox-title"
              className="min-w-0 flex-1 font-semibold break-words text-fg"
            >
              {title}
            </span>
            <span className="sr-only">Unread</span>
            <span className="flex-none text-caption leading-4.5 text-fg-subtle">{time}</span>
            <span className="ml-0.5 flex-none text-caption leading-4.5 font-semibold text-status-attention">
              Transfer
            </span>
          </button>
        </article>
      );
    case "invitation":
      return (
        <article
          aria-label={title}
          data-slot="inbox-workspace-item"
          data-kind={item.kind}
          data-workspace-id={item.workspace.id}
          data-invitation-id={item.id}
          className="flex flex-col rounded-row"
        >
          <div className="flex min-h-7.5 items-start gap-2 rounded-row px-2 py-1.5 text-body text-fg">
            <InitialTile
              name={item.workspace.name}
              tone={workspaceColorTone(item.workspace.color)}
              size="xs"
              className="mt-px"
            />
            <span
              data-slot="inbox-title"
              className="min-w-0 flex-1 font-semibold break-words text-fg"
            >
              {title}
            </span>
            <span className="sr-only">Unread</span>
            <span className="flex-none text-caption leading-4.5 text-fg-subtle">{time}</span>
          </div>
          <div
            role="group"
            aria-label={`Actions for ${title}`}
            className="flex items-center gap-1 pr-1 pb-2 pl-8"
          >
            {item.canJoin ? (
              <button
                type="button"
                disabled={pending}
                onClick={() => onJoin(item.id)}
                className="inline-flex h-6 cursor-pointer items-center rounded-capsule border-0 bg-accent px-2.25 text-label font-semibold text-fg-on-accent transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50"
              >
                Join
              </button>
            ) : (
              <button
                type="button"
                disabled={pending}
                onClick={onUpgrade}
                className="inline-flex h-6 cursor-pointer items-center rounded-capsule border-0 bg-accent px-2.25 text-label font-semibold text-fg-on-accent transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50"
              >
                Upgrade to join
              </button>
            )}
            <button
              type="button"
              disabled={pending}
              onClick={() => onDecline(item.id)}
              className="inline-flex h-6 cursor-pointer items-center rounded-capsule border-0 bg-fill-regular px-2.25 text-label font-medium text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50"
            >
              Decline
            </button>
          </div>
        </article>
      );
    case "access_request": {
      const roleLabel = ROLE_LABEL[requestRole];
      return (
        <article
          aria-label={title}
          data-slot="inbox-workspace-item"
          data-kind={item.kind}
          data-workspace-id={item.workspace.id}
          data-access-request-id={item.id}
          className="flex flex-col rounded-row"
        >
          <div className="flex min-h-7.5 items-start gap-2 rounded-row px-2 py-1.5 text-body text-fg">
            <InitialTile
              name={item.workspace.name}
              tone={workspaceColorTone(item.workspace.color)}
              size="xs"
              className="mt-px"
            />
            <span
              data-slot="inbox-title"
              className="min-w-0 flex-1 font-semibold break-words text-fg"
            >
              {title}
            </span>
            <span className="sr-only">Unread</span>
            <span className="flex-none text-caption leading-4.5 text-fg-subtle">{time}</span>
          </div>
          {item.message && (
            <p className="m-0 pr-2 pb-1.5 pl-8 text-label break-words text-fg-muted">
              “{item.message}”
            </p>
          )}
          <div
            role="group"
            aria-label={`Actions for ${title}`}
            className="flex items-center gap-1 pr-1 pb-2 pl-8"
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  disabled={pending}
                  aria-label={`Role: ${roleLabel}`}
                  className="ring-hairline inline-flex h-6 cursor-pointer items-center gap-1 rounded-capsule border-0 bg-transparent pr-1.25 pl-2 text-label font-medium text-fg ring-line outline-none ring-inset hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50"
                >
                  <span>{roleLabel}</span>
                  <ChevronDown aria-hidden="true" className="size-2.5 flex-none" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" aria-label={`Role for ${item.requester.name}`}>
                <DropdownMenuRadioGroup
                  value={requestRole}
                  onValueChange={(next) => {
                    if (next === "member" || next === "guest") {
                      onChangeRequestRole?.(item.id, next);
                    }
                  }}
                >
                  <DropdownMenuRadioItem value="member">Member</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="guest">Guest</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <button
              type="button"
              disabled={pending}
              onClick={() => onApproveRequest?.(item, requestRole)}
              className="inline-flex h-6 cursor-pointer items-center rounded-capsule border-0 bg-accent px-2.25 text-label font-semibold text-fg-on-accent transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50"
            >
              Approve
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => onDeclineRequest?.(item)}
              className="inline-flex h-6 cursor-pointer items-center rounded-capsule border-0 bg-fill-regular px-2.25 text-label font-medium text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50"
            >
              Decline
            </button>
          </div>
        </article>
      );
    }
  }
}

export interface WorkspaceNotificationRowProps {
  readonly notification: AccountNotification;
  readonly now: number;
  readonly onRead: (notification: AccountNotification) => void;
}

/** Pure presentational single-line row for an informational Workspace notification in Inbox `Done`. */
export function WorkspaceNotificationRow({
  notification,
  now,
  onRead,
}: WorkspaceNotificationRowProps) {
  const title = workspaceNotificationTitle(notification);
  const time = elapsed(notification.createdAt, now);

  return (
    <article
      aria-label={title}
      data-slot="inbox-workspace-notification"
      data-kind={notification.kind}
      data-notification-id={notification.id}
      className="flex flex-col rounded-row"
    >
      <button
        type="button"
        title={title}
        onClick={() => onRead(notification)}
        className="flex h-7.5 w-full min-w-0 cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2 text-left text-body text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <InitialTile
          name={notification.workspace.name}
          tone={workspaceColorTone(notification.workspace.color)}
          size="xs"
        />
        <UnreadTitle data-slot="inbox-title" unread={true} className="min-w-0 flex-1 text-fg">
          {title}
        </UnreadTitle>
        <span className="flex-none text-caption leading-4.5 text-fg-subtle">{time}</span>
        <StatusDot status="done" className="ml-0.5" />
      </button>
    </article>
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
