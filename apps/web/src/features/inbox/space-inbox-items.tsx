import {
  SPACE_ERROR_CODES,
  type AcceptInvitationOutput,
  type AccountNotification,
  type Space,
  type SpaceColor,
  type SpaceInboxItem,
  type SpaceInboxOwnershipTransferItem,
  type TransferAcceptedNotification,
  type TransferDeclinedNotification,
} from "@sigo/spaces/contract";
import {
  spaceErrorCode,
  spacesQueryKeys,
  useAcceptInvitation,
  useDeclineInvitation,
  useMarkNotificationRead,
  useSpaceInbox,
  type SpacesApi,
} from "@sigo/spaces/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { SpaceTile, StatusDot, toast, UnreadTitle, type SpaceTileTone } from "../../ui/index.ts";
import { settingsLink } from "../settings/settings-links.ts";
import {
  ReceiveTransferDialog,
  TransferOutcomeDialog,
} from "../spaces/space-transfer-receive-dialog.tsx";
import { useSpacesApi } from "../spaces/spaces-api.ts";
import { spacesLink } from "../spaces/spaces-links.ts";

// Account-level Space Inbox items (`DeskInboxSpaceItems`, decision 0105, ADR-0052, SIGO-586, SIGO-591).
// Actionable items render in Inbox `Needs you` (invitations and ownership transfers; SIGO-589 adds access requests).
// Informational notifications render as single lines in Inbox `Done` and clear when read.

export const EMPTY_SPACE_INBOX_ITEMS: readonly SpaceInboxItem[] = [];
export const EMPTY_ACCOUNT_NOTIFICATIONS: readonly AccountNotification[] = [];

const SPACE_COLOR_TONE: Record<SpaceColor, SpaceTileTone> = {
  "tile-1": 1,
  "tile-2": 2,
  "tile-3": 3,
  "tile-4": 4,
};

function spaceColorTone(color: SpaceColor): SpaceTileTone {
  return SPACE_COLOR_TONE[color];
}

function elapsed(since: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

export function spaceInboxItemTitle(item: SpaceInboxItem): string {
  switch (item.kind) {
    case "invitation":
      return `${item.inviterName} invited you to ${item.space.name}`;
    case "ownership_transfer":
      return `${item.fromName} wants you to own ${item.space.name}`;
  }
}

export function spaceNotificationTitle(notification: AccountNotification): string {
  switch (notification.kind) {
    case "invitation_accepted":
      return `${notification.actorName} joined ${notification.space.name}`;
    case "removed_from_space":
      return `You were removed from ${notification.space.name}`;
    case "transfer_accepted":
      return `${notification.actorName} is now the Owner of ${notification.space.name}`;
    case "transfer_declined":
      return `${notification.actorName} declined ownership of ${notification.space.name}`;
  }
}

function invitationActionError(error: unknown, action: "join" | "decline"): string {
  switch (spaceErrorCode(error)) {
    case SPACE_ERROR_CODES.joinLimitReached:
      return "You have reached your plan limit for joining Spaces as a Member.";
    case SPACE_ERROR_CODES.invitationExpired:
      return "This invitation expired.";
    case SPACE_ERROR_CODES.invitationRevoked:
    case SPACE_ERROR_CODES.invitationAlreadyAccepted:
    case SPACE_ERROR_CODES.notFound:
      return "This invitation is no longer valid.";
    default:
      return action === "join"
        ? "Could not join this Space. Try again."
        : "Could not decline this invitation. Try again.";
  }
}

function isStaleInvitationError(error: unknown): boolean {
  const code = spaceErrorCode(error);
  return (
    code === SPACE_ERROR_CODES.invitationExpired ||
    code === SPACE_ERROR_CODES.invitationRevoked ||
    code === SPACE_ERROR_CODES.invitationAlreadyAccepted ||
    code === SPACE_ERROR_CODES.notFound ||
    code === SPACE_ERROR_CODES.joinLimitReached
  );
}

export interface AccountSpaceInboxState {
  readonly api: SpacesApi | undefined;
  readonly items: readonly SpaceInboxItem[];
  readonly notifications: readonly AccountNotification[];
}

/**
 * Loads account-level Space Inbox items and unread informational notifications while signed in.
 * Refreshes on window focus (including Desktop and multi-window focus) and polls every 60 seconds (ADR-0052).
 */
export function useAccountSpaceInbox(enabled = true): AccountSpaceInboxState {
  const api = useSpacesApi();
  const queryClient = useQueryClient();
  const origin = api?.origin;
  const query = useSpaceInbox(api, { enabled });

  useEffect(() => {
    if (!enabled || !origin || typeof window === "undefined") return;
    const key = spacesQueryKeys.inbox(origin);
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
    items: query.data?.items ?? EMPTY_SPACE_INBOX_ITEMS,
    notifications: query.data?.notifications ?? EMPTY_ACCOUNT_NOTIFICATIONS,
  };
}

export interface SpaceInboxItemRowProps {
  readonly item: SpaceInboxItem;
  readonly now: number;
  readonly pending: boolean;
  readonly onJoin: (invitationId: string) => void;
  readonly onDecline: (invitationId: string) => void;
  readonly onUpgrade: () => void;
  readonly onOpenTransfer?: (item: SpaceInboxOwnershipTransferItem) => void;
}

/** Pure presentational row for an actionable Space item in Inbox `Needs you` (`DeskInboxSpaceItems`). */
export function SpaceInboxItemRow({
  item,
  now,
  pending,
  onJoin,
  onDecline,
  onUpgrade,
  onOpenTransfer,
}: SpaceInboxItemRowProps) {
  const title = spaceInboxItemTitle(item);
  const time = elapsed(item.createdAt, now);

  switch (item.kind) {
    case "ownership_transfer":
      return (
        <article
          aria-label={title}
          data-slot="inbox-space-item"
          data-kind={item.kind}
          data-space-id={item.space.id}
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
            <SpaceTile
              name={item.space.name}
              tone={spaceColorTone(item.space.color)}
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
          data-slot="inbox-space-item"
          data-kind={item.kind}
          data-space-id={item.space.id}
          data-invitation-id={item.id}
          className="flex flex-col rounded-row"
        >
          <div className="flex min-h-7.5 items-start gap-2 rounded-row px-2 py-1.5 text-body text-fg">
            <SpaceTile
              name={item.space.name}
              tone={spaceColorTone(item.space.color)}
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
  }
}

export interface SpaceNotificationRowProps {
  readonly notification: AccountNotification;
  readonly now: number;
  readonly onRead: (notification: AccountNotification) => void;
}

/** Pure presentational single-line row for an informational Space notification in Inbox `Done`. */
export function SpaceNotificationRow({ notification, now, onRead }: SpaceNotificationRowProps) {
  const title = spaceNotificationTitle(notification);
  const time = elapsed(notification.createdAt, now);

  return (
    <article
      aria-label={title}
      data-slot="inbox-space-notification"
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
        <SpaceTile
          name={notification.space.name}
          tone={spaceColorTone(notification.space.color)}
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
  readonly onJoined: (space: Space) => void;
  readonly onStale: () => void;
  readonly onDone: () => void;
}): Promise<void> {
  try {
    const { space } = await options.accept({ invitationId: options.invitationId });
    toast.success(`Welcome to ${space.name}`);
    options.onJoined(space);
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

/** Actionable Space items in Inbox `Needs you`, wired to the Space API mutations. */
export function SpaceInboxNeedsYouRows({
  api,
  items,
  now,
}: {
  readonly api: SpacesApi;
  readonly items: readonly SpaceInboxItem[];
  readonly now: number;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const acceptInvitation = useAcceptInvitation(api);
  const declineInvitation = useDeclineInvitation(api);
  const [pendingId, setPendingId] = useState<string | undefined>(undefined);
  const [activeTransfer, setActiveTransfer] = useState<SpaceInboxOwnershipTransferItem | undefined>(
    undefined,
  );

  function refreshInbox() {
    void queryClient.invalidateQueries({ queryKey: spacesQueryKeys.inbox(api.origin) });
  }

  function handleJoin(invitationId: string) {
    if (pendingId !== undefined) return;
    setPendingId(invitationId);
    void runInvitationJoin({
      invitationId,
      accept: (input) => acceptInvitation.mutateAsync(input),
      onJoined: (space) => {
        void navigate(spacesLink(space.id));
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

  function handleUpgrade() {
    void navigate(settingsLink("plan"));
  }

  return (
    <>
      {items.map((item) => (
        <SpaceInboxItemRow
          key={`space-item:${item.kind}:${item.id}`}
          item={item}
          now={now}
          pending={pendingId === item.id}
          onJoin={handleJoin}
          onDecline={handleDecline}
          onUpgrade={handleUpgrade}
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
          onAccepted={(space) => {
            void navigate(spacesLink(space.id));
          }}
          onUpgrade={handleUpgrade}
          onStale={refreshInbox}
        />
      )}
    </>
  );
}

/** Informational Space notifications in Inbox `Done`, cleared immediately when read. */
export function SpaceInboxDoneRows({
  api,
  notifications,
  now,
}: {
  readonly api: SpacesApi;
  readonly notifications: readonly AccountNotification[];
  readonly now: number;
}) {
  const navigate = useNavigate();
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
    if (notification.kind === "invitation_accepted") {
      void navigate(spacesLink(notification.space.id));
    }
  }

  return (
    <>
      {notifications.map((notification) => (
        <SpaceNotificationRow
          key={`space-notification:${notification.id}`}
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
