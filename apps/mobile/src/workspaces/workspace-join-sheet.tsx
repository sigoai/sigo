import {
  WORKSPACE_ERROR_CODES,
  type AccessRequestTarget,
  type Workspace,
  type WorkspaceColor,
} from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  useAcceptInvitation,
  useCreateAccessRequest,
  useDeclineInvitation,
  useInvitationPreview,
  useInvitationPreviewById,
  useInviteLinkPreview,
  useJoinByInviteLink,
  useWithdrawAccessRequest,
} from "@sigo/workspaces/headless";
import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, Icon, LoadingPanel, type IconName } from "../ui/index.ts";
import { purchaseWorkspaceJoinUpgrade, type PurchaseUpgrade } from "./storekit-upgrade.ts";
import {
  deriveInboxFallbackJoinState,
  deriveMobileInvitationState,
  deriveMobileInviteLinkState,
  mobileAvatarSlots,
  mobileJoinHeading,
  mobilePresenceSummary,
  workspaceInitial,
  type MobileJoinViewerSummary,
  type MobileWorkspaceJoinState,
  type MobileWorkspaceJoinTarget,
} from "./workspace-join-state.ts";
import { mobileWorkspacesApi } from "./workspaces-api.ts";

// iOS Join a Workspace sheet (board IOSWorkspaceJoin, decision 0105, ADR-0052):
// opened from push notification, universal/deep link (`/join/<token>` or invite link), or Inbox.
// Implements ready, otherAccount, upgrade (StoreKit seam), expired (plus revoked/linkOff), and removed states.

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

function joinFailureMessage(error: unknown): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.invitationExpired:
      return "This invitation has expired.";
    case WORKSPACE_ERROR_CODES.invitationRevoked:
    case WORKSPACE_ERROR_CODES.invitationAlreadyAccepted:
      return "This invitation is no longer valid.";
    case WORKSPACE_ERROR_CODES.inviteLinkInvalid:
      return "This invite link no longer works.";
    case WORKSPACE_ERROR_CODES.memberLimitReached:
      return "This Workspace has reached its limit of 200 people.";
    case WORKSPACE_ERROR_CODES.joinLimitReached:
      return "On Free, you can join one other Workspace as a Member.";
    default:
      return "Could not join this Workspace. Please try again.";
  }
}

function requestAccessErrorMessage(error: unknown): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.accessRequestRateLimited:
      return "You can only request access to this Workspace once every 24 hours.";
    case WORKSPACE_ERROR_CODES.accessRequestAlreadyPending:
      return "Your access request is already pending.";
    case WORKSPACE_ERROR_CODES.notFound:
      return "This Workspace is no longer available.";
    default:
      return "Could not request access. Please try again.";
  }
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
  readonly onUpgrade: () => void;
  readonly onRequestAccess: () => void;
  readonly onWithdrawRequest: () => void;
  readonly onGoToInbox: () => void;
  readonly onSignIn: () => void;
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
            text: state.joinedWorkspaceName
              ? `You're already a member of ${state.joinedWorkspaceName}. On Free, you can join one other Workspace as a Member.`
              : "On Free, you can join one other Workspace as a Member.",
          }
        : undefined;

  const sub =
    state.kind === "expired"
      ? `Ask ${state.inviterName} for a new one.`
      : state.kind === "signedOut" && state.source === "invitation"
        ? `Invitation for ${state.invitedEmail}`
        : undefined;

  const primary = (() => {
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
        return { label: "Upgrade to join", onPress: onUpgrade, testID: "workspace-join-upgrade" };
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
        return { label: "Not now", onPress: onClose, testID: "workspace-join-secondary" };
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

export interface WorkspaceJoinSheetProps {
  readonly service: URL;
  readonly target: MobileWorkspaceJoinTarget | undefined;
  readonly viewer?: MobileJoinViewerSummary | undefined;
  readonly purchaseUpgrade?: PurchaseUpgrade | undefined;
  readonly onClose: () => void;
  readonly onJoined?: ((workspace: Workspace) => void) | undefined;
  readonly onUseAnotherAccount: () => Promise<void> | void;
  readonly onGoToInbox: () => void;
  readonly onRequestSignIn: () => void;
}

export function WorkspaceJoinSheet({
  service,
  target,
  viewer,
  purchaseUpgrade = purchaseWorkspaceJoinUpgrade,
  onClose,
  onJoined,
  onUseAnotherAccount,
  onGoToInbox,
  onRequestSignIn,
}: WorkspaceJoinSheetProps) {
  if (!target) return null;
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <WorkspaceJoinSheetContent
        key={
          target.kind === "token"
            ? `token:${target.token}`
            : target.kind === "invitationId"
              ? `id:${target.invitationId}`
              : `removed:${target.workspaceName}`
        }
        service={service}
        target={target}
        viewer={viewer}
        purchaseUpgrade={purchaseUpgrade}
        onClose={onClose}
        onJoined={onJoined}
        onUseAnotherAccount={onUseAnotherAccount}
        onGoToInbox={onGoToInbox}
        onRequestSignIn={onRequestSignIn}
      />
    </Modal>
  );
}

function WorkspaceJoinSheetContent({
  service,
  target,
  viewer,
  purchaseUpgrade,
  onClose,
  onJoined,
  onUseAnotherAccount,
  onGoToInbox,
  onRequestSignIn,
}: Omit<WorkspaceJoinSheetProps, "target" | "purchaseUpgrade"> & {
  readonly target: MobileWorkspaceJoinTarget;
  readonly purchaseUpgrade: PurchaseUpgrade;
}) {
  const api = mobileWorkspacesApi(service);
  const colors = useThemeColors();
  const [forceUpgrade, setForceUpgrade] = useState(false);
  const [joinedWorkspace, setJoinedWorkspace] = useState<Workspace>();
  const [feedback, setFeedback] = useState<string | null>(null);
  const [upgrading, setUpgrading] = useState(false);
  const [requestSentId, setRequestSentId] = useState<string | null>(null);

  const isTokenInvite = target.kind === "token" && target.source === "invitation";
  const isTokenLink = target.kind === "token" && target.source === "link";
  const isInvitationId = target.kind === "invitationId";

  const tokenInvitationPreview = useInvitationPreview(api, isTokenInvite ? target.token : "", {
    enabled: isTokenInvite,
  });
  const tokenLinkPreview = useInviteLinkPreview(api, isTokenLink ? target.token : "", {
    enabled: isTokenLink,
  });
  const idInvitationPreview = useInvitationPreviewById(
    api,
    isInvitationId ? target.invitationId : "",
    { enabled: isInvitationId && viewer !== undefined },
  );

  const acceptInvitation = useAcceptInvitation(api);
  const declineInvitation = useDeclineInvitation(api);
  const joinInviteLink = useJoinByInviteLink(api);
  const createAccessRequest = useCreateAccessRequest(api);
  const withdrawAccessRequest = useWithdrawAccessRequest(api);

  const busy =
    upgrading ||
    acceptInvitation.isPending ||
    declineInvitation.isPending ||
    joinInviteLink.isPending ||
    createAccessRequest.isPending ||
    withdrawAccessRequest.isPending;

  async function refetchPreview() {
    if (isTokenInvite) await tokenInvitationPreview.refetch();
    else if (isTokenLink) await tokenLinkPreview.refetch();
    else if (isInvitationId) await idInvitationPreview.refetch();
  }

  async function handleJoin() {
    setFeedback(null);
    try {
      if (target.kind === "token" && target.source === "link") {
        const result = await joinInviteLink.mutateAsync({ token: target.token });
        setJoinedWorkspace(result.workspace);
        onJoined?.(result.workspace);
        return;
      }
      if (target.kind === "token") {
        const result = await acceptInvitation.mutateAsync({ token: target.token });
        setJoinedWorkspace(result.workspace);
        onJoined?.(result.workspace);
        return;
      }
      if (target.kind === "invitationId") {
        const result = await acceptInvitation.mutateAsync({ invitationId: target.invitationId });
        setJoinedWorkspace(result.workspace);
        onJoined?.(result.workspace);
      }
    } catch (error) {
      if (workspaceErrorCode(error) === WORKSPACE_ERROR_CODES.joinLimitReached) {
        setForceUpgrade(true);
        await refetchPreview();
        return;
      }
      setFeedback(joinFailureMessage(error));
    }
  }

  async function handleDecline() {
    setFeedback(null);
    try {
      if (target.kind === "token" && target.source === "invitation") {
        await declineInvitation.mutateAsync({ token: target.token });
      } else if (target.kind === "invitationId") {
        await declineInvitation.mutateAsync({ invitationId: target.invitationId });
      }
      onClose();
    } catch {
      setFeedback("Could not decline this invitation. Please try again.");
    }
  }

  async function handleUpgrade() {
    setFeedback(null);
    setUpgrading(true);
    try {
      const outcome = await purchaseUpgrade();
      if (outcome.kind === "purchased") {
        setForceUpgrade(false);
        await refetchPreview();
      } else if (outcome.kind === "unavailable") {
        setFeedback(
          "App Store subscriptions are not available in this build yet. You can still join Workspaces as a Guest for free.",
        );
      } else if (outcome.kind === "failed") {
        setFeedback(outcome.message);
      }
    } finally {
      setUpgrading(false);
    }
  }

  function accessRequestTarget(): AccessRequestTarget | undefined {
    if (target.kind === "token") {
      return target.source === "link"
        ? { kind: "inviteLink", token: target.token }
        : { kind: "invitation", token: target.token };
    }
    if (target.kind === "invitationId" && target.workspaceId) {
      return { kind: "workspace", workspaceId: target.workspaceId };
    }
    return undefined;
  }

  async function handleRequestAccess() {
    const requestTarget = accessRequestTarget();
    if (!requestTarget) return;
    setFeedback(null);
    try {
      const created = await createAccessRequest.mutateAsync({ target: requestTarget });
      setRequestSentId(created.id);
    } catch (error) {
      setFeedback(requestAccessErrorMessage(error));
    }
  }

  async function handleWithdrawRequest() {
    if (!requestSentId) return;
    setFeedback(null);
    try {
      await withdrawAccessRequest.mutateAsync({ requestId: requestSentId });
      setRequestSentId(null);
    } catch {
      setFeedback("Could not withdraw your request. Please try again.");
    }
  }

  async function handleUseAnotherAccount() {
    setFeedback(null);
    await onUseAnotherAccount();
  }

  const resolvedState: MobileWorkspaceJoinState | "loading" | "error" = (() => {
    if (target.kind === "removed") {
      return { kind: "removed", workspaceName: target.workspaceName };
    }
    if (joinedWorkspace) {
      return {
        kind: "joined",
        workspace: {
          id: joinedWorkspace.id,
          name: joinedWorkspace.name,
          color: joinedWorkspace.color,
          memberCount: joinedWorkspace.memberCount,
        },
      };
    }
    if (isTokenInvite) {
      if (tokenInvitationPreview.data) {
        return deriveMobileInvitationState(tokenInvitationPreview.data, { forceUpgrade });
      }
      if (tokenInvitationPreview.isPending) return "loading";
      return "error";
    }
    if (isTokenLink) {
      if (tokenLinkPreview.data) {
        return deriveMobileInviteLinkState(tokenLinkPreview.data, { forceUpgrade });
      }
      if (tokenLinkPreview.isPending) return "loading";
      return "error";
    }
    if (target.kind === "invitationId") {
      if (idInvitationPreview.data) {
        return deriveMobileInvitationState(idInvitationPreview.data, { forceUpgrade });
      }
      if (target.fallback && viewer) {
        return deriveInboxFallbackJoinState(target.fallback, viewer, forceUpgrade);
      }
      if (idInvitationPreview.isPending) return "loading";
      if (workspaceErrorCode(idInvitationPreview.error) === WORKSPACE_ERROR_CODES.notFound) {
        return target.workspaceName
          ? { kind: "removed", workspaceName: target.workspaceName }
          : { kind: "revoked" };
      }
    }
    return "error";
  })();

  if (resolvedState === "loading") {
    return (
      <View style={[styles.sheet, { backgroundColor: colors.surfaceModal }]}>
        <LoadingPanel label="Loading invitation" />
      </View>
    );
  }

  if (resolvedState === "error") {
    return (
      <View style={[styles.sheet, { backgroundColor: colors.surfaceModal }]}>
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
        <View style={styles.errorBody}>
          <Callout
            tone="destructive"
            alert
            testID="workspace-join-error"
            action={{ label: "Retry", onPress: () => void refetchPreview() }}
          >
            Could not load this invitation. Check your connection and try again.
          </Callout>
        </View>
      </View>
    );
  }

  return (
    <WorkspaceJoinSheetView
      state={resolvedState}
      busy={busy}
      feedback={feedback}
      requestSentId={requestSentId}
      canRequestAccess={accessRequestTarget() !== undefined}
      onClose={onClose}
      onJoin={() => void handleJoin()}
      onDecline={() => void handleDecline()}
      onUseAnotherAccount={() => void handleUseAnotherAccount()}
      onUpgrade={() => void handleUpgrade()}
      onRequestAccess={() => void handleRequestAccess()}
      onWithdrawRequest={() => void handleWithdrawRequest()}
      onGoToInbox={() => {
        onClose();
        onGoToInbox();
      }}
      onSignIn={() => {
        onClose();
        onRequestSignIn();
      }}
    />
  );
}

const styles = StyleSheet.create({
  sheet: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  grabber: {
    alignSelf: "center",
    width: 36,
    height: 5,
    borderRadius: 999,
  },
  closeRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingTop: 6,
  },
  closeButton: {
    width: 32,
    height: 32,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  body: {
    flexGrow: 1,
    alignItems: "center",
    gap: 22,
    paddingTop: 28,
    paddingBottom: 24,
  },
  errorBody: {
    flex: 1,
    justifyContent: "center",
  },
  heroGroup: {
    alignItems: "center",
    gap: 14,
    width: "100%",
  },
  workspaceIdentity: {
    alignItems: "center",
    gap: 8,
  },
  workspaceTile: {
    width: 64,
    height: 64,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  glyphCircle: {
    width: 60,
    height: 60,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  headingBlock: {
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    width: "100%",
  },
  peopleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  avatarStack: {
    flexDirection: "row",
    alignItems: "center",
  },
  avatar: {
    width: 30,
    height: 30,
    borderRadius: 999,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarOverlap: {
    marginLeft: -7,
  },
  noticeBox: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 16,
  },
  noticeIcon: {
    marginTop: 1,
  },
  feedbackWrap: {
    alignSelf: "stretch",
  },
  actions: {
    gap: 6,
    paddingTop: 8,
  },
});
