import {
  isInviteLinkToken,
  WORKSPACE_ERROR_CODES,
  type WorkspaceColor,
} from "@sigo/workspaces/contract";
import {
  clearSessionInviteLinkSecrets,
  createWorkspacesApi,
  workspaceErrorCode,
  workspacesQueryKeys,
  useAcceptInvitation,
  useAccessRequestStatus,
  useCreateAccessRequest,
  useDeclineInvitation,
  useJoinByInviteLink,
  useWithdrawAccessRequest,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { toast } from "../../ui/index.ts";
import { readAccountBearerToken, signInHref } from "../account/account-api.ts";
import {
  saveReturnPath,
  unreachedComputersMessage,
  useBrowserAccountSession,
} from "../account/account-session.ts";
import { MissingService } from "../account/account-states.tsx";
import { availableLark, larkResult } from "../account/lark-login.ts";
import { leaveApp } from "../account/page-location.ts";
import { isOfficial, selectedService } from "../account/service-choice.ts";
import { serviceMetadataQuery } from "../account/service-metadata.ts";
import { useSignOut } from "../account/sign-out.ts";
import { SignInSuggestion } from "../settings/sign-in-methods.tsx";
import {
  isJoinTokenDead,
  joinProviders,
  joinedWorkspaceFrom,
  resolveJoinViewState,
  useJoinNavigation,
} from "./use-join-navigation.ts";
import {
  acceptFailureMessage,
  browserAuthFetch,
  JOINED_REDIRECT_DELAY_MS,
  requestAccessFailureMessage,
  WorkspaceJoinLoading,
  WorkspaceJoinPreviewError,
} from "./workspace-join-chrome.tsx";
import { WorkspaceJoinView } from "./workspace-join-view.tsx";
import { WorkspaceLarkLogin } from "./workspace-lark-login.tsx";
import { useLarkVerification } from "./workspace-lark-verification.tsx";
import { workspacesLink } from "./workspaces-links.ts";

const route = getRouteApi("/join/$token");

/** Route container for `/join/$token`, which only opens in a browser (decision 0105). */
export function WorkspaceJoinPage() {
  const { token } = route.useParams();
  const search = route.useSearch();
  const service = selectedService(search);

  if (!service) return <MissingService />;
  return (
    <>
      <SignInSuggestion service={service} />
      <WorkspaceJoinWithService
        key={`${service.origin}:${token}`}
        service={service}
        token={token}
      />
    </>
  );
}

function WorkspaceJoinWithService({ service, token }: { service: URL; token: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const browserSession = useBrowserAccountSession(service);
  const [joinedWorkspace, setJoinedWorkspace] = useState<
    | {
        readonly address: string;
        readonly id: string;
        readonly name: string;
        readonly color: WorkspaceColor;
        readonly memberCount: number;
      }
    | undefined
  >(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const [joinLimitHit, setJoinLimitHit] = useState(false);

  const authRevision = browserSession.data?.user.id ?? "signed-out";

  const api: WorkspacesApi = createWorkspacesApi({
    origin: service.origin,
    fetch: browserAuthFetch(readAccountBearerToken(service)),
  });

  const isLink = isInviteLinkToken(token);
  const invitationPreview = useQuery({
    ...api.utils.invitations.preview.queryOptions({
      input: { token },
      queryKey: [...workspacesQueryKeys.invitationPreview(api.origin, token), authRevision],
    }),
    enabled: !isLink && token.length > 0,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const linkPreview = useQuery({
    ...api.utils.inviteLink.preview.queryOptions({
      input: { token },
      queryKey: [...workspacesQueryKeys.inviteLinkPreview(api.origin, token), authRevision],
    }),
    enabled: isLink && token.length > 0,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const preview = isLink ? linkPreview.data : invitationPreview.data;
  const workspaceId = preview && "workspace" in preview ? preview.workspace.id : "";
  const accept = useAcceptInvitation(api);
  const joinLink = useJoinByInviteLink(api);
  const decline = useDeclineInvitation(api);
  const createAccessRequest = useCreateAccessRequest(api);
  const withdrawAccessRequest = useWithdrawAccessRequest(api);
  const [localRequestId, setLocalRequestId] = useState<string | undefined>(undefined);

  const isDeadToken = isJoinTokenDead(
    isLink,
    linkPreview.data?.status,
    invitationPreview.data?.status,
  );
  const verification = useLarkVerification(workspaceId, service, isDeadToken ? token : undefined);
  const isSignedInViewer = Boolean(
    isLink ? linkPreview.data?.viewer : invitationPreview.data?.viewer,
  );
  const accessRequestTarget = isLink
    ? ({ kind: "inviteLink", token } as const)
    : ({ kind: "invitation", token } as const);
  const requestStatus = useAccessRequestStatus(api, accessRequestTarget, {
    enabled: isDeadToken && isSignedInViewer,
  });

  const accessRequestPendingId =
    requestStatus.data?.status === "pending"
      ? requestStatus.data.id
      : requestStatus.data?.status === "none"
        ? undefined
        : localRequestId;

  const signedOutPreview = isLink
    ? linkPreview.data?.status === "active" && !linkPreview.data.viewer
    : invitationPreview.data?.status === "pending" && !invitationPreview.data.viewer;

  const path = location.pathname + location.searchStr;
  const [otherWays, setOtherWays] = useState(false);
  const result = larkResult(service, path);
  const verify =
    workspaceErrorCode(
      isDeadToken ? createAccessRequest.error : (accept.error ?? joinLink.error),
    ) === WORKSPACE_ERROR_CODES.larkVerificationRequired ||
    !!(result && result.lark !== "verified");
  const lark = useQuery({
    queryKey: ["lark-login", service.origin, token],
    queryFn: () => availableLark(service, token),
    enabled: signedOutPreview,
    retry: false,
  });
  const metadata = useQuery({
    ...serviceMetadataQuery(service),
    enabled: signedOutPreview || result?.lark === "choice",
  });

  const { openWorkspace, openPlanUpgrade, leaveJoinPage } = useJoinNavigation({
    api,
    service,
    locationPath: location.pathname,
    locationSearch: location.searchStr,
    navigate,
  });

  // After joining, display the brief `joined` confirmation state, then open the Workspace with a welcome toast.
  useEffect(() => {
    if (!joinedWorkspace) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      toast.success(`Welcome to ${joinedWorkspace.name}`);
      void navigate({
        ...workspacesLink(joinedWorkspace.address),
        replace: true,
      });
    }, JOINED_REDIRECT_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [joinedWorkspace, navigate]);

  const previewPending = isLink ? linkPreview.isPending : invitationPreview.isPending;
  const refetchPreview = async (): Promise<void> => {
    await (isLink ? linkPreview.refetch() : invitationPreview.refetch());
  };
  const switchAccount = useSignOut(service, async (unreached) => {
    clearSessionInviteLinkSecrets(queryClient, service.origin);
    if (unreached.length > 0) toast.warning(unreachedComputersMessage(unreached));
    await refetchPreview();
  });

  if (previewPending) {
    return <WorkspaceJoinLoading serverLabel={isOfficial(service) ? "Official" : service.host} />;
  }

  const state = resolveJoinViewState(
    isLink,
    linkPreview.data,
    invitationPreview.data,
    joinedWorkspace,
    joinLimitHit,
  );

  if (
    (isLink
      ? linkPreview.isError || !linkPreview.data
      : invitationPreview.isError || !invitationPreview.data) ||
    !state
  ) {
    return (
      <WorkspaceJoinPreviewError
        serverLabel={isOfficial(service) ? "Official" : service.host}
        onRetry={() => void refetchPreview()}
      />
    );
  }

  const providers = joinProviders(metadata.data);

  if (!otherWays && !isSignedInViewer && (result || (state.kind === "signedOut" && lark.data))) {
    return (
      <WorkspaceLarkLogin
        service={service}
        token={token}
        path={path}
        state={state}
        providers={providers}
        result={result}
        onBack={() => setOtherWays(true)}
      />
    );
  }

  return (
    <WorkspaceJoinView
      state={state}
      service={service}
      providers={providers}
      providersPending={metadata.isPending}
      actionPending={
        verification.action.isPending ||
        accept.isPending ||
        joinLink.isPending ||
        decline.isPending ||
        createAccessRequest.isPending ||
        withdrawAccessRequest.isPending ||
        switchAccount.isPending
      }
      actionError={
        verification.action.isError
          ? "Could not verify with Lark. Try again or ask the Owner to check the app."
          : verification.conflict
            ? "This Lark account belongs to " +
              verification.conflict.name +
              ". Switch to that account to use it."
            : actionError
      }
      {...(verify &&
        isSignedInViewer &&
        (isDeadToken || workspaceId) && {
          verification: verification.conflict
            ? "Switch account"
            : verification.choice
              ? "Link Lark and verify"
              : "Continue with Lark",
        })}
      {...(accessRequestPendingId !== undefined && { accessRequestPendingId })}
      onRequestAccess={() => {
        setActionError(undefined);
        if (!isSignedInViewer) {
          const returnPath = `${location.pathname}${location.searchStr}`;
          saveReturnPath(service, returnPath);
          void navigate({ to: "/login", search: { redirect: returnPath } });
          return;
        }
        if (verify) {
          verification.action.mutate();
          return;
        }
        createAccessRequest.mutate(
          { target: accessRequestTarget },
          {
            onSuccess: (created) => {
              setLocalRequestId(created.id);
            },
            onError: (error) => {
              const code = workspaceErrorCode(error);
              if (code === WORKSPACE_ERROR_CODES.larkVerificationRequired) {
                setActionError("Verify your company in Lark to request access.");
                return;
              }
              if (code === WORKSPACE_ERROR_CODES.alreadyMember) {
                void refetchPreview();
                return;
              }
              if (code === WORKSPACE_ERROR_CODES.accessRequestAlreadyPending) {
                void requestStatus.refetch();
                return;
              }
              setActionError(requestAccessFailureMessage(error));
            },
          },
        );
      }}
      onWithdrawAccessRequest={() => {
        if (!accessRequestPendingId) return;
        setActionError(undefined);
        withdrawAccessRequest.mutate(
          { requestId: accessRequestPendingId },
          {
            onSuccess: () => {
              setLocalRequestId(undefined);
              toast("Request withdrawn");
            },
            onError: (error) => {
              if (workspaceErrorCode(error) === WORKSPACE_ERROR_CODES.accessRequestAlreadyDecided) {
                void requestStatus.refetch();
                void refetchPreview();
                return;
              }
              setActionError("Could not withdraw your request. Try again.");
            },
          },
        );
      }}
      onJoin={() => {
        setActionError(undefined);
        if (verify && isSignedInViewer && workspaceId) {
          verification.action.mutate();
          return;
        }
        const onError = (error: unknown) => {
          if (workspaceErrorCode(error) === WORKSPACE_ERROR_CODES.joinLimitReached) {
            setJoinLimitHit(true);
            void refetchPreview();
            return;
          }
          setActionError(acceptFailureMessage(error));
          void refetchPreview();
        };
        if (isLink) {
          joinLink.mutate(
            { token },
            { onSuccess: (result) => setJoinedWorkspace(joinedWorkspaceFrom(result)), onError },
          );
        } else {
          accept.mutate(
            { token },
            { onSuccess: (result) => setJoinedWorkspace(joinedWorkspaceFrom(result)), onError },
          );
        }
      }}
      onDecline={() => {
        setActionError(undefined);
        if (isLink) {
          void leaveJoinPage();
          return;
        }
        decline.mutate(
          { token },
          {
            onSuccess: () => void leaveJoinPage(),
            onError: () => {
              setActionError("Could not decline this invitation. Try again.");
            },
          },
        );
      }}
      onOpenWorkspace={(workspaceId) => void openWorkspace(workspaceId)}
      onSignIn={(provider) => {
        // Save the full `/join/<token>?service=...` path so OAuth handoff on `/` returns right back here.
        saveReturnPath(service, `${location.pathname}${location.searchStr}`);
        leaveApp(signInHref(service, provider));
      }}
      onUseAnotherAccount={() => {
        setActionError(undefined);
        setJoinLimitHit(false);
        switchAccount.mutate(undefined, {
          onError: () => setActionError("Could not sign out. Try again."),
        });
      }}
      onUpgrade={() => void openPlanUpgrade()}
      onNotNow={() => void leaveJoinPage()}
    />
  );
}
