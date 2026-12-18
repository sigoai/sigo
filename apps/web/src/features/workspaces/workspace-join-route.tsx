import { clearServiceAccountQueries } from "@sigo/accounts/headless";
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
import {
  probeService,
  readAccountBearerToken,
  signInHref,
  signOut,
} from "../account/account-api.ts";
import {
  accountEnvironmentsQuery,
  saveReturnPath,
  useBrowserAccountSession,
} from "../account/account-session.ts";
import { MissingService } from "../account/account-states.tsx";
import { leaveApp } from "../account/page-location.ts";
import { isOfficial, selectedService } from "../account/service-choice.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { desktopProxyFetch } from "../desktop/desktop-proxy-fetch.ts";
import { readDesktopService } from "../desktop/host-relay-account.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
import {
  isJoinTokenDead,
  joinAuthRevision,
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

const route = getRouteApi("/join/$token");

/** Route container for `/join/$token`: works on both Web and Desktop (opened via deep link). */
export function WorkspaceJoinPage() {
  const { token } = route.useParams();
  const search = route.useSearch();
  const context = route.useRouteContext();
  const bridge = useDesktopBridge();
  const desktopHost = useDesktopHost();
  const service =
    selectedService(search, desktopHost) ?? (bridge ? readDesktopService(bridge) : undefined);

  if (!service) return <MissingService />;
  return (
    <WorkspaceJoinWithService
      key={`${service.origin}:${token}`}
      service={service}
      token={token}
      isDesktop={Boolean(context.host)}
      localEnvironmentId={context.local?.environmentId}
    />
  );
}

function WorkspaceJoinWithService({
  service,
  token,
  isDesktop,
  localEnvironmentId,
}: {
  service: URL;
  token: string;
  isDesktop: boolean;
  localEnvironmentId: string | undefined;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const bridge = useDesktopBridge();
  const desktopHost = useDesktopHost();
  const desktopAccount = useDesktopAccount();
  const browserSession = useBrowserAccountSession(isDesktop ? undefined : service);
  const [joinedWorkspace, setJoinedWorkspace] = useState<
    | {
        readonly id: string;
        readonly name: string;
        readonly color: WorkspaceColor;
        readonly memberCount: number;
      }
    | undefined
  >(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const [joinLimitHit, setJoinLimitHit] = useState(false);

  const authRevision = joinAuthRevision(
    isDesktop,
    desktopAccount.data,
    browserSession.data?.user.id,
  );

  const apiFetch =
    isDesktop && bridge?.cloud
      ? desktopProxyFetch(bridge.cloud)
      : desktopHost
        ? desktopHost.authenticatedFetch(service)
        : browserAuthFetch(readAccountBearerToken(service));
  const api: WorkspacesApi = createWorkspacesApi({ origin: service.origin, fetch: apiFetch });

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

  const metadata = useQuery({
    queryKey: ["service-metadata", service.origin],
    queryFn: ({ signal }) => probeService(service, signal),
    enabled: !isDesktop && signedOutPreview,
    retry: false,
  });

  const { openWorkspace, openPlanUpgrade, leaveJoinPage } = useJoinNavigation({
    service,
    localEnvironmentId,
    locationPath: location.pathname,
    locationSearch: location.searchStr,
    navigate,
    queryClient,
  });

  // After joining, display the brief `joined` confirmation state, then open the Workspace with a welcome toast.
  useEffect(() => {
    if (!joinedWorkspace) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      toast.success(`Welcome to ${joinedWorkspace.name}`);
      void (async () => {
        if (localEnvironmentId) {
          await navigate({
            to: "/computers/$environmentId",
            params: { environmentId: localEnvironmentId },
            search: { workspaces: joinedWorkspace.id },
            replace: true,
          });
          return;
        }
        try {
          const envs = await queryClient.ensureQueryData(accountEnvironmentsQuery(service));
          const first = envs.environments[0];
          if (cancelled) return;
          if (first) {
            await navigate({
              to: "/computers/$environmentId",
              params: { environmentId: first.id },
              search: { workspaces: joinedWorkspace.id },
              replace: true,
            });
            return;
          }
        } catch {
          // Fall back to My computers when environments cannot be read.
        }
        if (!cancelled) await navigate({ to: "/", search: {}, replace: true });
      })();
    }, JOINED_REDIRECT_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [joinedWorkspace, localEnvironmentId, navigate, queryClient, service]);

  const previewPending = isLink ? linkPreview.isPending : invitationPreview.isPending;
  const refetchPreview = async (): Promise<void> => {
    await (isLink ? linkPreview.refetch() : invitationPreview.refetch());
  };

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

  const providers = joinProviders(isDesktop, metadata.data);

  return (
    <WorkspaceJoinView
      state={state}
      service={service}
      providers={providers}
      providersPending={!isDesktop && metadata.isPending}
      actionPending={
        accept.isPending ||
        joinLink.isPending ||
        decline.isPending ||
        createAccessRequest.isPending ||
        withdrawAccessRequest.isPending
      }
      actionError={actionError}
      {...(accessRequestPendingId !== undefined && { accessRequestPendingId })}
      onRequestAccess={() => {
        setActionError(undefined);
        if (!isSignedInViewer) {
          if (desktopHost) return desktopHost.requestNativeSignIn("user_action", service.origin);
          if (isDesktop) return void bridge?.signIn("github");
          const returnPath = `${location.pathname}${location.searchStr}`;
          saveReturnPath(service, returnPath);
          void navigate({ to: "/login", search: { redirect: returnPath } });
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
        if (desktopHost) return desktopHost.requestNativeSignIn("user_action", service.origin);
        if (isDesktop) return void bridge?.signIn(provider);
        // Save the full `/join/<token>?service=...` path so OAuth handoff on `/` returns right back here.
        saveReturnPath(service, `${location.pathname}${location.searchStr}`);
        leaveApp(signInHref(service, provider));
      }}
      onUseAnotherAccount={() => {
        setActionError(undefined);
        setJoinLimitHit(false);
        if (desktopHost) {
          clearSessionInviteLinkSecrets(queryClient, service.origin);
          desktopHost.signOut(service.origin);
          return void clearServiceAccountQueries(queryClient, service.origin).then(refetchPreview);
        }
        if (isDesktop) {
          clearSessionInviteLinkSecrets(queryClient, service.origin);
          return void bridge?.signOut().then(refetchPreview);
        }
        void signOut(service)
          .catch(() => {
            // Local token is cleared even when the remote sign-out request fails.
          })
          .then(async () => {
            clearSessionInviteLinkSecrets(queryClient, service.origin);
            await clearServiceAccountQueries(queryClient, service.origin);
            await refetchPreview();
          });
      }}
      onUpgrade={() => void openPlanUpgrade()}
      onNotNow={() => void leaveJoinPage()}
    />
  );
}
