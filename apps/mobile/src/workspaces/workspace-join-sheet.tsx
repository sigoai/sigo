import {
  WORKSPACE_ERROR_CODES,
  type AccessRequestTarget,
  type Workspace,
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
import { Modal, Pressable, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Callout, Icon, LoadingPanel } from "../ui/index.ts";
import { planPurchase, type PurchaseUpgrade } from "./storekit-upgrade.ts";
import { WorkspaceJoinSheetView } from "./workspace-join-sheet-view.tsx";
import {
  deriveInboxFallbackJoinState,
  deriveMobileInvitationState,
  deriveMobileInviteLinkState,
  type MobileJoinViewerSummary,
  type MobileWorkspaceJoinState,
  type MobileWorkspaceJoinTarget,
} from "./workspace-join-state.ts";

export {
  WorkspaceJoinSheetView,
  type WorkspaceJoinSheetViewProps,
} from "./workspace-join-sheet-view.tsx";
import { workspaceJoinStyles as styles } from "./workspace-join-styles.ts";
import { mobileWorkspacesApi } from "./workspaces-api.ts";

// iOS Join a Workspace sheet (board IOSWorkspaceJoin, decision 0105, ADR-0052):
// opened from push notification, universal/deep link (`/join/<token>` or invite link), or Inbox.
// Implements ready, otherAccount, upgrade (StoreKit seam), expired (plus revoked/linkOff), and removed states.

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
  purchaseUpgrade = planPurchase,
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
  readonly purchaseUpgrade: PurchaseUpgrade | undefined;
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

  const activePreview = isTokenInvite
    ? tokenInvitationPreview
    : isTokenLink
      ? tokenLinkPreview
      : idInvitationPreview;

  async function refetchPreview() {
    if (target.kind !== "removed") await activePreview.refetch();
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

  async function handleUpgrade(purchase: PurchaseUpgrade) {
    setFeedback(null);
    setUpgrading(true);
    try {
      const outcome = await purchase();
      if (outcome.kind === "purchased") {
        setForceUpgrade(false);
        await refetchPreview();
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
    try {
      await onUseAnotherAccount();
    } catch {
      setFeedback("Could not sign out of this account. Check your connection and try again.");
    }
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
            action={{
              label: "Retry",
              loading: activePreview.isFetching,
              onPress: () => void refetchPreview(),
            }}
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
      onUpgrade={purchaseUpgrade && (() => void handleUpgrade(purchaseUpgrade))}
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
