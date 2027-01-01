// Account-level Workspace items inside mobile Inbox (board IOSInbox `workspaceItems=true`, decision 0105, ADR-0052).
// Renders invitation, Access request, and ownership transfer cards under Needs you, plus unread
// informational notifications under Done. Acting on an item resolves it on every device.
import type {
  AccountNotification,
  WorkspaceInboxAccessRequestItem,
  WorkspaceInboxInvitationItem,
  WorkspaceInboxItem,
  WorkspaceInboxOwnershipTransferItem,
  WorkspaceInviteRole,
} from "@sigo/workspaces/contract";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, InitialTile, PersonMark } from "../ui/index.ts";
import type { TaskWaiting, TaskTarget } from "../workspaces/task-waiting.ts";
import { workspaceInitial } from "../workspaces/workspace-join-state.ts";
import { elapsed } from "./inbox-view.ts";
import { AccessRequestCard, InvitationCard, TransferCard } from "./inbox-workspace-cards.tsx";
import {
  workspaceColorToTileTone,
  workspaceInboxStyles as styles,
} from "./inbox-workspace-styles.ts";
import { RowShape } from "./terminal-row.tsx";

export interface WorkspaceInboxHandlers {
  readonly now: number;
  readonly onOpenTask?: ((target: TaskTarget) => void) | undefined;
  readonly onOpenInvitation: (item: WorkspaceInboxInvitationItem) => void;
  readonly onAcceptInvitation: (item: WorkspaceInboxInvitationItem) => Promise<void>;
  readonly onDeclineInvitation: (item: WorkspaceInboxInvitationItem) => Promise<void>;
  readonly onApproveAccessRequest: (
    item: WorkspaceInboxAccessRequestItem,
    role: WorkspaceInviteRole,
  ) => Promise<void>;
  readonly onDeclineAccessRequest: (item: WorkspaceInboxAccessRequestItem) => Promise<void>;
  readonly onAcceptTransfer: (item: WorkspaceInboxOwnershipTransferItem) => Promise<void>;
  readonly onDeclineTransfer: (item: WorkspaceInboxOwnershipTransferItem) => Promise<void>;
  readonly onMarkNotificationRead: (notification: AccountNotification) => void;
  readonly onOpenRemoved: (workspaceName: string) => void;
}

export function WorkspaceWaitingRows({
  waiting,
  service,
  now,
  onOpen,
}: {
  readonly waiting: TaskWaiting;
  readonly service: URL;
  readonly now: number;
  readonly onOpen: (target: TaskTarget) => void;
}) {
  return (
    <View>
      {waiting.overflow.map(({ workspace, total, items }) => (
        <Text key={workspace.id} className="px-5 py-1 text-callout text-fg-muted">
          {`${workspace.name}: showing the oldest ${items.length} of ${total} waiting.`}
        </Text>
      ))}
      {waiting.rows.map(
        ({ workspace, subject, commentId, reason, actorName, via, excerpt, since }) => {
          const name = actorName ?? "Former member";
          const review = reason === "review";
          const author = via ? (review ? via : `${name} via ${via}`) : name;
          const assignment = reason === "assignment";
          const place = subject.kind === "task" ? subject.key : subject.title;
          const title = review
            ? `${author} delivered ${place}`
            : assignment
              ? `${author} gave you ${place}`
              : `${author} in ${place}`;
          const time = elapsed(since, now);
          return (
            <RowShape
              key={JSON.stringify([workspace.id, subject.kind, subject.id])}
              mark={<PersonMark name={name} />}
              name={title}
              line={assignment || review ? subject.title : (excerpt ?? undefined)}
              needs
              strong
              right={time}
              accessibilityLabel={`${assignment || review ? title : author + " mentioned you in " + place}${subject.kind === "task" ? ", " + subject.title : ""}, ${excerpt ? excerpt + ", " : ""}${time} ago`}
              onPress={() =>
                onOpen({
                  service: service.origin,
                  workspaceId: workspace.id,
                  ...(subject.kind === "task"
                    ? { taskId: subject.id }
                    : { taskId: null, documentId: subject.id }),
                  commentId,
                  reason,
                  title,
                  message: assignment || review ? subject.title : excerpt,
                })
              }
            />
          );
        },
      )}
    </View>
  );
}

export function WorkspaceInboxNeedsYouCards({
  items,
  handlers,
}: {
  readonly items: readonly WorkspaceInboxItem[];
  readonly handlers: WorkspaceInboxHandlers;
}) {
  if (items.length === 0) return null;
  return (
    <View testID="inbox-workspace-items">
      {items.map((item) => {
        switch (item.kind) {
          case "invitation":
            return <InvitationCard key={item.id} item={item} handlers={handlers} />;
          case "access_request":
            return <AccessRequestCard key={item.id} item={item} handlers={handlers} />;
          case "ownership_transfer":
            return <TransferCard key={item.id} item={item} handlers={handlers} />;
        }
      })}
    </View>
  );
}

export function workspaceNotificationSummary(notification: AccountNotification): string {
  switch (notification.kind) {
    case "explainer_public_removed":
      return "Sigo turned off your public Explainer link";
    case "member_paused":
      return `${notification.actorName} needs to verify with Lark to return to ${notification.workspace.name}`;
    case "invitation_accepted":
      return `${notification.actorName} joined ${notification.workspace.name}`;
    case "removed_from_workspace":
      return `You were removed from ${notification.workspace.name}`;
    case "access_request_approved":
      return `${notification.actorName} approved your request to join ${notification.workspace.name}`;
    case "access_request_declined":
      return `${notification.actorName} declined your request to join ${notification.workspace.name}`;
    case "transfer_accepted":
      return `${notification.actorName} accepted ownership of ${notification.workspace.name}`;
    case "transfer_declined":
      return `${notification.actorName} declined ownership of ${notification.workspace.name}`;
  }
}

/** Compact informational Workspace notifications shown in Inbox `Done`; tapping clears when read. */
export function WorkspaceInboxDoneRows({
  notifications,
  handlers,
}: {
  readonly notifications: readonly AccountNotification[];
  readonly handlers: WorkspaceInboxHandlers;
}) {
  const colors = useThemeColors();
  if (notifications.length === 0) return null;
  return (
    <View
      testID="inbox-workspace-done-rows"
      style={[styles.doneGroup, { backgroundColor: colors.surfaceCard }]}
    >
      {notifications.map((notification, index) => {
        const text = workspaceNotificationSummary(notification);
        return (
          <Pressable
            key={notification.id}
            testID={`inbox-workspace-notification-${notification.id}`}
            accessibilityRole="button"
            accessibilityLabel={text}
            onPress={() => {
              handlers.onMarkNotificationRead(notification);
              if (notification.kind === "removed_from_workspace") {
                handlers.onOpenRemoved(notification.workspace.name);
              }
            }}
            style={[
              styles.doneRow,
              index > 0 && {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: colors.lineHair,
              },
            ]}
          >
            {notification.kind === "explainer_public_removed" ? (
              <Icon name="globe-outline" size={16} color={colors.fgMuted} />
            ) : (
              <InitialTile
                letter={workspaceInitial(notification.workspace.name)}
                tone={workspaceColorToTileTone(notification.workspace.color)}
              />
            )}
            <Text numberOfLines={2} className="min-w-0 flex-1 text-callout font-medium text-fg">
              {text}
            </Text>
            <Text className="shrink-0 text-label text-fg-subtle">
              {elapsed(notification.createdAt, handlers.now)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
