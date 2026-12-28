import {
  type AccountNotification,
  type WorkspaceColor,
  type WorkspaceInboxAccessRequestItem,
  type WorkspaceInboxItem,
  type WorkspaceInboxOwnershipTransferItem,
  type WorkspaceInviteRole,
} from "@sigo/workspaces/contract";
import { ChevronDown, Globe2 } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  InitialTile,
  StatusDot,
  UnreadTitle,
  type InitialTileTone,
} from "../../ui/index.ts";
import { ROLE_LABEL } from "./workspace-members.ts";

// Account-level Workspace Inbox rows (`DeskInboxWorkspaceItems`, decision 0105, ADR-0052, SIGO-586, SIGO-589, SIGO-591).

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
    case "explainer_public_removed":
      return "Sigo turned off your public Explainer link";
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

/** Where `Next that needs you` puts the focus. */
export const workspaceInboxItemElementId = (itemId: string) => `inbox-workspace-item-${itemId}`;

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
          id={workspaceInboxItemElementId(item.id)}
          tabIndex={-1}
          aria-label={title}
          data-slot="inbox-workspace-item"
          data-kind={item.kind}
          data-workspace-id={item.workspace.id}
          data-transfer-id={item.id}
          className="flex flex-col rounded-row outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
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
              className="min-w-0 flex-1 font-medium break-words text-fg"
            >
              {title}
            </span>
            <span className="sr-only">Unread</span>
            <span className="flex-none text-label leading-4.5 text-fg-subtle">{time}</span>
            <span className="ml-0.5 flex-none text-label leading-4.5 font-semibold text-status-attention">
              Transfer
            </span>
          </button>
        </article>
      );
    case "invitation":
      return (
        <article
          id={workspaceInboxItemElementId(item.id)}
          tabIndex={-1}
          aria-label={title}
          data-slot="inbox-workspace-item"
          data-kind={item.kind}
          data-workspace-id={item.workspace.id}
          data-invitation-id={item.id}
          className="flex flex-col rounded-row outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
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
              className="min-w-0 flex-1 font-medium break-words text-fg"
            >
              {title}
            </span>
            <span className="sr-only">Unread</span>
            <span className="flex-none text-label leading-4.5 text-fg-subtle">{time}</span>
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
                className="inline-flex h-6 cursor-pointer items-center rounded-capsule border-0 bg-fill-primary px-2.25 text-label font-semibold text-fg-on-primary transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50"
              >
                Join
              </button>
            ) : (
              <button
                type="button"
                disabled={pending}
                onClick={onUpgrade}
                className="inline-flex h-6 cursor-pointer items-center rounded-capsule border-0 bg-fill-primary px-2.25 text-label font-semibold text-fg-on-primary transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50"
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
          id={workspaceInboxItemElementId(item.id)}
          tabIndex={-1}
          aria-label={title}
          data-slot="inbox-workspace-item"
          data-kind={item.kind}
          data-workspace-id={item.workspace.id}
          data-access-request-id={item.id}
          className="flex flex-col rounded-row outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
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
              className="min-w-0 flex-1 font-medium break-words text-fg"
            >
              {title}
            </span>
            <span className="sr-only">Unread</span>
            <span className="flex-none text-label leading-4.5 text-fg-subtle">{time}</span>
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
              className="inline-flex h-6 cursor-pointer items-center rounded-capsule border-0 bg-fill-primary px-2.25 text-label font-semibold text-fg-on-primary transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50"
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
      className="flex flex-col rounded-row outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <button
        type="button"
        title={title}
        onClick={() => onRead(notification)}
        className="flex h-7.5 w-full min-w-0 cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2 text-left text-body text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        {notification.kind === "explainer_public_removed" ? (
          <Globe2 className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
        ) : (
          <InitialTile
            name={notification.workspace.name}
            tone={workspaceColorTone(notification.workspace.color)}
            size="xs"
          />
        )}
        <UnreadTitle data-slot="inbox-title" unread={true} className="min-w-0 flex-1 text-fg">
          {title}
        </UnreadTitle>
        <span className="flex-none text-label leading-4.5 text-fg-subtle">{time}</span>
        <StatusDot status="done" className="ml-0.5" />
      </button>
    </article>
  );
}
