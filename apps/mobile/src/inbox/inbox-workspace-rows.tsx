import type { InitialTileTone } from "@sigo/design-tokens";
import {
  WORKSPACE_ERROR_CODES,
  type AccountNotification,
  type WorkspaceColor,
  type WorkspaceInboxAccessRequestItem,
  type WorkspaceInboxInvitationItem,
  type WorkspaceInboxItem,
  type WorkspaceInboxOwnershipTransferItem,
  type WorkspaceInviteRole,
} from "@sigo/workspaces/contract";
import { workspaceErrorCode } from "@sigo/workspaces/headless";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Callout, Icon, Menu, InitialTile, type MenuOption } from "../ui/index.ts";
import { roleLabel, workspaceInitial } from "../workspaces/workspace-join-state.ts";
import { elapsed } from "./inbox-view.ts";

// Account-level Workspace items inside mobile Inbox (board IOSInbox `workspaceItems=true`, decision 0105, ADR-0052).
// Renders invitation, Access request, and ownership transfer cards under Needs you, plus unread
// informational notifications under Done. Acting on an item resolves it on every device.

const ROLE_OPTIONS: readonly MenuOption<WorkspaceInviteRole>[] = [
  { value: "member", label: "Member", testID: "workspace-request-role-member" },
  { value: "guest", label: "Guest", testID: "workspace-request-role-guest" },
];

export function workspaceColorToTileTone(color: WorkspaceColor): InitialTileTone {
  switch (color) {
    case "tile-1":
      return 1;
    case "tile-2":
      return 2;
    case "tile-3":
      return 3;
    case "tile-4":
      return 4;
  }
}

export interface WorkspaceInboxHandlers {
  readonly now: number;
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

function WorkspaceActionPill({
  label,
  primary = false,
  disabled,
  testID,
  onPress,
}: {
  readonly label: string;
  readonly primary?: boolean;
  readonly disabled: boolean;
  readonly testID: string;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      testID={testID}
      onPress={onPress}
      style={[
        styles.actionPill,
        {
          backgroundColor: primary ? colors.accent : colors.fillRegular,
          opacity: disabled ? 0.6 : 1,
        },
      ]}
    >
      <Text
        numberOfLines={1}
        className={`text-body font-semibold ${primary ? "text-fg-on-accent" : "text-fg"}`}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function InvitationCard({
  item,
  handlers,
}: {
  readonly item: WorkspaceInboxInvitationItem;
  readonly handlers: WorkspaceInboxHandlers;
}) {
  const colors = useThemeColors();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = `${item.inviterName} invited you to ${item.workspace.name}`;
  const meta = `Workspace invitation · ${roleLabel(item.role)}`;

  async function accept() {
    if (busy) return;
    if (!item.canJoin) {
      handlers.onOpenInvitation(item);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await handlers.onAcceptInvitation(item);
    } catch (caught) {
      if (workspaceErrorCode(caught) === WORKSPACE_ERROR_CODES.joinLimitReached) {
        handlers.onOpenInvitation(item);
      } else {
        setError("Could not join this Workspace. Please try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function decline() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await handlers.onDeclineInvitation(item);
    } catch {
      setError("Could not decline this invitation. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View
      testID={`inbox-workspace-invitation-${item.id}`}
      style={[
        styles.card,
        {
          backgroundColor: colors.surfaceCard,
          borderColor: colors.statusAttentionRing,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${meta}`}
        testID={`inbox-workspace-invitation-open-${item.id}`}
        onPress={() => handlers.onOpenInvitation(item)}
        style={styles.headerRow}
      >
        <InitialTile
          letter={workspaceInitial(item.workspace.name)}
          tone={workspaceColorToTileTone(item.workspace.color)}
        />
        <View style={styles.headerText}>
          <Text className="text-title font-bold text-fg">{title}</Text>
          <Text className="text-label text-fg-subtle">{meta}</Text>
        </View>
        <Text className="shrink-0 self-start text-label font-semibold text-status-attention">
          {elapsed(item.createdAt, handlers.now)}
        </Text>
      </Pressable>

      {error && (
        <View style={styles.errorWrap}>
          <Callout tone="warning" alert testID={`inbox-workspace-error-${item.id}`}>
            {error}
          </Callout>
        </View>
      )}

      <View accessibilityLabel={`Actions for ${title}`} style={styles.actionsRow}>
        <WorkspaceActionPill
          label={item.canJoin ? "Join" : "Upgrade to join"}
          primary
          disabled={busy}
          testID={`inbox-workspace-join-${item.id}`}
          onPress={() => void accept()}
        />
        <WorkspaceActionPill
          label="Decline"
          disabled={busy}
          testID={`inbox-workspace-decline-${item.id}`}
          onPress={() => void decline()}
        />
      </View>
    </View>
  );
}

function AccessRequestCard({
  item,
  handlers,
}: {
  readonly item: WorkspaceInboxAccessRequestItem;
  readonly handlers: WorkspaceInboxHandlers;
}) {
  const colors = useThemeColors();
  const [role, setRole] = useState<WorkspaceInviteRole>("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = `${item.requester.name} asked to join ${item.workspace.name}`;
  const currentRoleLabel = roleLabel(role);

  async function approve() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await handlers.onApproveAccessRequest(item, role);
    } catch (caught) {
      if (workspaceErrorCode(caught) === WORKSPACE_ERROR_CODES.joinLimitReached) {
        setError(
          `${item.requester.name} needs to upgrade to join as a Member. You can approve as Guest instead.`,
        );
      } else {
        setError("Could not approve this request. Please try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function decline() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await handlers.onDeclineAccessRequest(item);
    } catch {
      setError("Could not decline this request. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View
      testID={`inbox-workspace-request-${item.id}`}
      style={[
        styles.card,
        {
          backgroundColor: colors.surfaceCard,
          borderColor: colors.statusAttentionRing,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <InitialTile
          letter={workspaceInitial(item.workspace.name)}
          tone={workspaceColorToTileTone(item.workspace.color)}
        />
        <View style={styles.headerText}>
          <Text className="text-title font-bold text-fg">{title}</Text>
          <Text className="text-label text-fg-subtle">Access request</Text>
        </View>
        <Text className="shrink-0 self-start text-label font-semibold text-status-attention">
          {elapsed(item.createdAt, handlers.now)}
        </Text>
      </View>

      {item.message !== null && item.message.trim().length > 0 && (
        <Text numberOfLines={2} className="mt-2 text-body text-fg-muted">
          {item.message}
        </Text>
      )}

      {error && (
        <View style={styles.errorWrap}>
          <Callout tone="warning" alert testID={`inbox-workspace-error-${item.id}`}>
            {error}
          </Callout>
        </View>
      )}

      <View accessibilityLabel={`Actions for ${title}`} style={styles.actionsRow}>
        <Menu
          title="Role"
          options={ROLE_OPTIONS}
          value={role}
          onSelect={setRole}
          testID={`inbox-workspace-role-${item.id}`}
          accessibilityLabel={`Role: ${currentRoleLabel}`}
        >
          <View style={[styles.rolePill, { borderColor: colors.line }]}>
            <Text className="text-body font-medium text-fg">{currentRoleLabel}</Text>
            <Icon accessible={false} name="chevron-down" size={12} color={colors.fg} />
          </View>
        </Menu>
        <WorkspaceActionPill
          label="Approve"
          primary
          disabled={busy}
          testID={`inbox-workspace-approve-${item.id}`}
          onPress={() => void approve()}
        />
        <WorkspaceActionPill
          label="Decline"
          disabled={busy}
          testID={`inbox-workspace-decline-${item.id}`}
          onPress={() => void decline()}
        />
      </View>
    </View>
  );
}

function TransferCard({
  item,
  handlers,
}: {
  readonly item: WorkspaceInboxOwnershipTransferItem;
  readonly handlers: WorkspaceInboxHandlers;
}) {
  const colors = useThemeColors();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = `${item.fromName} wants you to own ${item.workspace.name}`;

  async function accept() {
    if (busy) return;
    if (!item.canOwn) {
      setError("On Free, you can own one Workspace. Upgrade to accept ownership.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await handlers.onAcceptTransfer(item);
    } catch (caught) {
      if (workspaceErrorCode(caught) === WORKSPACE_ERROR_CODES.limitReached) {
        setError("On Free, you can own one Workspace. Upgrade to accept ownership.");
      } else {
        setError("Could not accept ownership transfer. Please try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function decline() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await handlers.onDeclineTransfer(item);
    } catch {
      setError("Could not decline ownership transfer. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View
      testID={`inbox-workspace-transfer-${item.id}`}
      style={[
        styles.card,
        {
          backgroundColor: colors.surfaceCard,
          borderColor: colors.statusAttentionRing,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <InitialTile
          letter={workspaceInitial(item.workspace.name)}
          tone={workspaceColorToTileTone(item.workspace.color)}
        />
        <View style={styles.headerText}>
          <Text className="text-title font-bold text-fg">{title}</Text>
          <Text className="text-label text-fg-subtle">Ownership transfer</Text>
        </View>
        <Text className="shrink-0 self-start text-label font-semibold text-status-attention">
          {elapsed(item.createdAt, handlers.now)}
        </Text>
      </View>

      {error && (
        <View style={styles.errorWrap}>
          <Callout tone="warning" alert testID={`inbox-workspace-error-${item.id}`}>
            {error}
          </Callout>
        </View>
      )}

      <View accessibilityLabel={`Actions for ${title}`} style={styles.actionsRow}>
        <WorkspaceActionPill
          label={item.canOwn ? "Accept" : "Upgrade to accept"}
          primary
          disabled={busy}
          testID={`inbox-workspace-accept-transfer-${item.id}`}
          onPress={() => void accept()}
        />
        <WorkspaceActionPill
          label="Decline"
          disabled={busy}
          testID={`inbox-workspace-decline-${item.id}`}
          onPress={() => void decline()}
        />
      </View>
    </View>
  );
}

/** Workspace invitation, Access request, and ownership transfer cards inside Inbox `Needs you`. */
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
            <InitialTile
              letter={workspaceInitial(notification.workspace.name)}
              tone={workspaceColorToTileTone(notification.workspace.color)}
            />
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

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 16,
    marginBottom: 10,
    padding: 14,
    borderRadius: 20,
    borderWidth: 1,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  actionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 12,
  },
  actionPill: {
    flex: 1,
    height: 36,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  rolePill: {
    height: 36,
    borderRadius: 999,
    borderWidth: 1,
    paddingLeft: 14,
    paddingRight: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  errorWrap: {
    marginTop: 10,
  },
  doneGroup: {
    marginHorizontal: 16,
    marginBottom: 10,
    borderRadius: 20,
    overflow: "hidden",
  },
  doneRow: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
});
