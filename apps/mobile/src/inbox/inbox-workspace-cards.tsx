// Inbox Workspace action cards: invitations, access requests, and ownership transfers.
import {
  WORKSPACE_ERROR_CODES,
  type WorkspaceInboxAccessRequestItem,
  type WorkspaceInboxInvitationItem,
  type WorkspaceInboxOwnershipTransferItem,
  type WorkspaceInviteRole,
} from "@sigo/workspaces/contract";
import { workspaceErrorCode } from "@sigo/workspaces/headless";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Callout, Icon, InitialTile, Menu, type MenuOption } from "../ui/index.ts";
import { planPurchase } from "../workspaces/storekit-upgrade.ts";
import { roleLabel, workspaceInitial } from "../workspaces/workspace-join-state.ts";
import { elapsed } from "./inbox-view.ts";
import type { WorkspaceInboxHandlers } from "./inbox-workspace-rows.tsx";
import {
  workspaceColorToTileTone,
  workspaceInboxStyles as styles,
} from "./inbox-workspace-styles.ts";

const ROLE_OPTIONS: readonly MenuOption<WorkspaceInviteRole>[] = [
  { value: "member", label: "Member", testID: "workspace-request-role-member" },
  { value: "guest", label: "Guest", testID: "workspace-request-role-guest" },
];

/** Over the join limit, the button opens the invitation, which offers the upgrade or explains the limit. */
export const overLimitLabel = planPurchase ? "Upgrade to join" : "View invitation";

export const OWN_LIMIT_COPY =
  "You already own a Workspace, and Free includes one. You can't buy a plan yet, so you can't accept this one.";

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

export function InvitationCard({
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
          label={item.canJoin ? "Join" : overLimitLabel}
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

export function AccessRequestCard({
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

export function TransferCard({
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
    setBusy(true);
    setError(null);
    try {
      await handlers.onAcceptTransfer(item);
    } catch (caught) {
      if (workspaceErrorCode(caught) === WORKSPACE_ERROR_CODES.limitReached) {
        setError(OWN_LIMIT_COPY);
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

      {!item.canOwn && (
        <View style={styles.errorWrap}>
          <Callout tone="neutral" testID={`inbox-workspace-limit-${item.id}`}>
            {OWN_LIMIT_COPY}
          </Callout>
        </View>
      )}

      <View accessibilityLabel={`Actions for ${title}`} style={styles.actionsRow}>
        {item.canOwn && (
          <WorkspaceActionPill
            label="Accept"
            primary
            disabled={busy}
            testID={`inbox-workspace-accept-transfer-${item.id}`}
            onPress={() => void accept()}
          />
        )}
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
