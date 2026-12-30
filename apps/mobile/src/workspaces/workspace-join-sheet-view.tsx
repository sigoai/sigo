import type { WorkspaceColor } from "@sigo/workspaces/contract";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
// Workspace join sheet view: invitation, invite link, request access, upgrade, and removed states.
import type { IconName } from "../ui/index.ts";
import { Button, Callout, Icon } from "../ui/index.ts";
import {
  mobileAvatarSlots,
  mobileJoinHeading,
  mobilePresenceSummary,
  workspaceInitial,
  type MobileWorkspaceJoinState,
} from "./workspace-join-state.ts";
import { workspaceJoinStyles as styles } from "./workspace-join-styles.ts";

const DISCLOSURE_COPY =
  "You'll see every Task, Document, Design, and published evidence here, including what already exists.";

function tilePalette(
  color: WorkspaceColor,
  colors: ReturnType<typeof useThemeColors>,
): { readonly bg: string; readonly fg: string } {
  switch (color) {
    case "tile-1":
      return { bg: colors.tile1, fg: colors.fgOnTile1 };
    case "tile-2":
      return { bg: colors.tile2, fg: colors.fgOnTile2 };
    case "tile-3":
      return { bg: colors.tile3, fg: colors.fgOnTile3 };
    case "tile-4":
      return { bg: colors.tile4, fg: colors.fgOnTile4 };
  }
}

function joinLimitCopy(
  state: Extract<MobileWorkspaceJoinState, { kind: "upgrade" }>,
  canUpgrade: boolean,
): string {
  const limit = "On Free, you can join one other Workspace as a Member.";
  const reason = state.joinedWorkspaceName
    ? `You're already a member of ${state.joinedWorkspaceName}. ${limit}`
    : limit;
  if (canUpgrade) return reason;
  const inviter = state.source === "invitation" ? state.inviterName : "someone there";
  return `${reason} You can't buy a plan yet. Ask ${inviter} to invite you as a Guest instead, which is always free.`;
}

export interface WorkspaceJoinSheetViewProps {
  readonly state: MobileWorkspaceJoinState;
  readonly busy: boolean;
  readonly feedback?: string | null;
  readonly requestSentId?: string | null;
  readonly canRequestAccess?: boolean;
  readonly onClose: () => void;
  readonly onJoin: () => void;
  readonly onDecline: () => void;
  readonly onUseAnotherAccount: () => void;
  /** Omitted when this build cannot sell a plan: the sheet then explains the limit without an upgrade button. */
  readonly onUpgrade?: (() => void) | undefined;
  readonly onRequestAccess: () => void;
  readonly onWithdrawRequest: () => void;
  readonly onGoToInbox: () => void;
  readonly onSignIn: () => void;
  readonly onLark?: (() => void) | undefined;
}

export function WorkspaceJoinSheetView({
  state,
  busy,
  feedback,
  requestSentId,
  canRequestAccess = true,
  onClose,
  onJoin,
  onDecline,
  onUseAnotherAccount,
  onUpgrade,
  onRequestAccess,
  onWithdrawRequest,
  onGoToInbox,
  onSignIn,
  onLark,
}: WorkspaceJoinSheetViewProps) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const heading = mobileJoinHeading(state);
  const live =
    state.kind === "ready" ||
    state.kind === "otherAccount" ||
    state.kind === "upgrade" ||
    state.kind === "signedOut";
  const showWorkspace = live || state.kind === "alreadyMember" || state.kind === "joined";
  const showGlyph = !showWorkspace;
  const glyphName: IconName =
    state.kind === "expired"
      ? "time-outline"
      : state.kind === "removed"
        ? "lock-closed-outline"
        : "ban-outline";

  const notice =
    state.kind === "otherAccount"
      ? {
          kind: "otherAccount" as const,
          text: `This invitation was sent to ${state.invitedEmail}. You're signed in as ${state.viewer.email}.`,
        }
      : state.kind === "upgrade"
        ? {
            kind: "upgrade" as const,
            text: joinLimitCopy(state, onUpgrade !== undefined),
          }
        : undefined;

  const sub =
    state.kind === "expired"
      ? `Ask ${state.inviterName} for a new one.`
      : state.kind === "signedOut" && state.source === "invitation"
        ? `Invitation for ${state.invitedEmail}`
        : undefined;

  const primary = (() => {
    if (onLark)
      return { label: "Continue with Lark", onPress: onLark, testID: "workspace-join-lark" };
    switch (state.kind) {
      case "ready":
        return {
          label: `Join ${state.workspace.name}`,
          onPress: onJoin,
          testID: "workspace-join-primary",
        };
      case "otherAccount":
        return {
          label: `Join as ${state.viewer.email}`,
          onPress: onJoin,
          testID: "workspace-join-primary",
        };
      case "upgrade":
        return onUpgrade
          ? { label: "Upgrade to join", onPress: onUpgrade, testID: "workspace-join-upgrade" }
          : { label: "Go to Inbox", onPress: onGoToInbox, testID: "workspace-join-inbox" };
      case "expired":
      case "revoked":
      case "linkOff":
        if (requestSentId) {
          return {
            label: "Withdraw request",
            onPress: onWithdrawRequest,
            testID: "workspace-join-withdraw",
          };
        }
        return canRequestAccess
          ? { label: "Request access", onPress: onRequestAccess, testID: "workspace-join-request" }
          : { label: "Go to Inbox", onPress: onGoToInbox, testID: "workspace-join-inbox" };
      case "removed":
        return { label: "Go to Inbox", onPress: onGoToInbox, testID: "workspace-join-inbox" };
      case "alreadyMember":
      case "joined":
        return { label: "Go to Inbox", onPress: onGoToInbox, testID: "workspace-join-inbox" };
      case "signedOut":
        return { label: "Sign in to join", onPress: onSignIn, testID: "workspace-join-signin" };
    }
  })();

  const secondary = (() => {
    if (state.kind === "signedOut" && onLark)
      return { label: "Other ways to sign in", onPress: onSignIn, testID: "workspace-join-signin" };
    switch (state.kind) {
      case "ready":
        return state.source === "invitation"
          ? { label: "Decline", onPress: onDecline, testID: "workspace-join-secondary" }
          : { label: "Not now", onPress: onClose, testID: "workspace-join-secondary" };
      case "otherAccount":
        return {
          label: "Use another account",
          onPress: onUseAnotherAccount,
          testID: "workspace-join-secondary",
        };
      case "upgrade":
        return onUpgrade
          ? { label: "Not now", onPress: onClose, testID: "workspace-join-secondary" }
          : undefined;
      default:
        return undefined;
    }
  })();

  // oxlint-disable-next-line sigo/blue-in-progress-only -- IOSWorkspaceJoin board uses status-active-dim for the otherAccount notice (decision 0105)
  const otherAccountBg = colors.statusActiveDim;
  // oxlint-disable-next-line sigo/blue-in-progress-only -- IOSWorkspaceJoin board uses status-active for the otherAccount notice icon (decision 0105)
  const otherAccountIcon = colors.statusActive;

  return (
    <View
      testID={`workspace-join-sheet-${state.kind}`}
      style={[
        styles.sheet,
        {
          backgroundColor: colors.surfaceModal,
          paddingBottom: Math.max(insets.bottom, 20),
        },
      ]}
    >
      <View accessible={false} style={[styles.grabber, { backgroundColor: colors.fillStrong }]} />
      <View style={styles.closeRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          testID="workspace-join-close"
          onPress={onClose}
          hitSlop={8}
          style={[styles.closeButton, { backgroundColor: colors.fillRegular }]}
        >
          <Icon accessible={false} name="close" size={14} color={colors.fgMuted} />
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={styles.body}
        showsVerticalScrollIndicator={false}
        bounces={false}
      >
        <View style={styles.heroGroup}>
          {showWorkspace && (
            <View style={styles.workspaceIdentity}>
              {(() => {
                const tone = tilePalette(state.workspace.color, colors);
                return (
                  <View
                    accessible={false}
                    style={[styles.workspaceTile, { backgroundColor: tone.bg }]}
                  >
                    <Text className="text-display-sm font-bold" style={{ color: tone.fg }}>
                      {workspaceInitial(state.workspace.name)}
                    </Text>
                  </View>
                );
              })()}
              <Text className="text-body font-semibold text-fg">{state.workspace.name}</Text>
            </View>
          )}

          {showGlyph && (
            <View
              accessible={false}
              style={[styles.glyphCircle, { backgroundColor: colors.fillRegular }]}
            >
              <Icon accessible={false} name={glyphName} size={26} color={colors.fgMuted} />
            </View>
          )}

          <View style={styles.headingBlock}>
            <Text
              accessibilityRole="header"
              testID="workspace-join-heading"
              className="text-center text-headline font-bold text-fg"
            >
              {heading}
            </Text>
            {sub !== undefined && (
              <Text testID="workspace-join-sub" className="text-center text-callout text-fg-muted">
                {sub}
              </Text>
            )}
          </View>
        </View>

        {live && (
          <View style={styles.peopleRow} testID="workspace-join-people">
            <View accessible={false} style={styles.avatarStack}>
              {mobileAvatarSlots(state.members, state.workspace.memberCount).map((slot, index) => (
                <View
                  key={slot.id}
                  style={[
                    styles.avatar,
                    {
                      borderColor: colors.surfaceModal,
                      backgroundColor: slot.overflow ? colors.fillRegular : colors.fillStrong,
                    },
                    index > 0 && styles.avatarOverlap,
                  ]}
                >
                  <Text
                    className={`text-label font-semibold ${slot.overflow ? "text-fg-muted" : "text-fg"}`}
                  >
                    {slot.label}
                  </Text>
                </View>
              ))}
            </View>
            <Text className="shrink text-body text-fg-muted">
              {mobilePresenceSummary(state.members, state.workspace.memberCount)}
            </Text>
          </View>
        )}

        {notice && (
          <View
            accessibilityRole="alert"
            testID={`workspace-join-notice-${notice.kind}`}
            style={[
              styles.noticeBox,
              {
                backgroundColor: notice.kind === "upgrade" ? colors.accentDim : otherAccountBg,
              },
            ]}
          >
            <Icon
              accessible={false}
              name="alert-circle-outline"
              size={18}
              color={notice.kind === "upgrade" ? colors.accent : otherAccountIcon}
              style={styles.noticeIcon}
            />
            <Text className="flex-1 text-left text-body text-fg">{notice.text}</Text>
          </View>
        )}

        {requestSentId && (
          <Callout tone="accent" testID="workspace-join-request-sent">
            Request sent. You'll get access as soon as someone approves it.
          </Callout>
        )}

        {live && (
          <Text className="px-2 text-center text-label text-fg-subtle">{DISCLOSURE_COPY}</Text>
        )}

        {feedback && (
          <View style={styles.feedbackWrap}>
            <Callout tone="warning" alert testID="workspace-join-feedback">
              {feedback}
            </Callout>
          </View>
        )}
      </ScrollView>

      <View style={styles.actions}>
        <Button
          variant="accent"
          size="large"
          full
          loading={busy}
          testID={primary.testID}
          onPress={primary.onPress}
        >
          {primary.label}
        </Button>
        {secondary && (
          <Button
            variant="ghost"
            size="regular"
            full
            disabled={busy}
            testID={secondary.testID}
            onPress={secondary.onPress}
          >
            {secondary.label}
          </Button>
        )}
      </View>
    </View>
  );
}
