import type { AccountProvider } from "@sigo/accounts/contract";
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
import { getRouteApi, Link, useLocation, useNavigate } from "@tanstack/react-router";
import { Clock } from "lucide-react";
import { useEffect, useState } from "react";

import {
  Alert,
  AlertDescription,
  Button,
  cn,
  Skeleton,
  InitialTile,
  Spinner,
  toast,
  type InitialTileTone,
} from "../../ui/index.ts";
import {
  probeService,
  readAccountBearerToken,
  signInHref,
  signOut,
} from "../account/account-api.ts";
import { Brand } from "../account/account-chrome.tsx";
import {
  accountEnvironmentsQuery,
  saveReturnPath,
  useBrowserAccountSession,
} from "../account/account-session.ts";
import { MissingService } from "../account/account-states.tsx";
import { leaveApp } from "../account/page-location.ts";
import { isOfficial, selectedService } from "../account/service-choice.ts";
import { PROVIDERS } from "../account/sign-in-page.tsx";
import { desktopProxyFetch } from "../desktop/desktop-proxy-fetch.ts";
import { readDesktopService } from "../desktop/host-relay-account.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
import {
  deriveInviteLinkJoinState,
  deriveWorkspaceJoinState,
  invitationHeading,
  inviteLinkHeading,
  memberAvatarSlots,
  memberPresenceSummary,
  type WorkspaceJoinState,
} from "./workspace-join-state.ts";

// Invitation preview and join flow (board WebWorkspaceJoin, decision 0105, ADR-0052).
// Route `/join/$token`: works signed out or signed in on Web and Desktop (opened via deep link).

const WORKSPACE_TILE_TONE: Record<WorkspaceColor, InitialTileTone> = {
  "tile-1": 1,
  "tile-2": 2,
  "tile-3": 3,
  "tile-4": 4,
};

// oxlint-disable-next-line sigo/blue-in-progress-only -- WebWorkspaceJoin board uses status-active-dim for the otherAccount notice (decision 0105)
const OTHER_ACCOUNT_BG = "bg-status-active-dim";
const OTHER_ACCOUNT_NOTICE_CLASS = `flex items-start gap-2.5 self-stretch rounded-card ${OTHER_ACCOUNT_BG} px-3.5 py-3 text-left`;
// oxlint-disable-next-line sigo/blue-in-progress-only -- WebWorkspaceJoin board uses status-active for the otherAccount notice icon (decision 0105)
const OTHER_ACCOUNT_ICON_CLASS = "mt-px flex-none text-status-active";

const JOINED_REDIRECT_DELAY_MS = 600;

function browserAuthFetch(token: string | undefined): (request: Request) => Promise<Response> {
  if (!token) return (request) => fetch(request);
  return (request) => {
    const headers = new Headers(request.headers);
    headers.set("Authorization", `Bearer ${token}`);
    return fetch(new Request(request, { headers }));
  };
}

function CheckBadgeIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 8.5l3 3 6-7" />
    </svg>
  );
}

function MailOffIcon() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="6" width="17" height="12.5" rx="2" />
      <path d="M4 7l8 6 8-6" />
      <path d="M3 3l18 18" />
    </svg>
  );
}

function LinkOffIcon() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9.5 14.5l-1 1a3.5 3.5 0 0 1-5-5l3-3a3.5 3.5 0 0 1 4.6-.3" />
      <path d="M14.5 9.5l1-1a3.5 3.5 0 0 1 5 5l-3 3a3.5 3.5 0 0 1-4.6.3" />
      <path d="M3 3l18 18" />
    </svg>
  );
}

const UPGRADE_NOTICE_CLASS =
  "flex items-start gap-2.5 self-stretch rounded-card bg-accent-dim px-3.5 py-3 text-left";
const UPGRADE_ICON_CLASS = "mt-px flex-none text-accent";

function NoticeIcon({ tone = "active" }: { readonly tone?: "active" | "accent" }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      className={tone === "accent" ? UPGRADE_ICON_CLASS : OTHER_ACCOUNT_ICON_CLASS}
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 5v3.5M8 11v.1" />
    </svg>
  );
}

function acceptFailureMessage(error: unknown): string {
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
      return "You have reached your plan limit for joining Workspaces as a Member.";
    default:
      return "Could not join this Workspace. Try again.";
  }
}

function requestAccessFailureMessage(error: unknown): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.accessRequestRateLimited:
      return "You can only request access to this Workspace once every 24 hours.";
    case WORKSPACE_ERROR_CODES.notFound:
      return "This invitation is no longer valid.";
    default:
      return "Could not request access. Try again.";
  }
}

function joinHeading(state: WorkspaceJoinState): string {
  switch (state.kind) {
    case "signedOut":
    case "ready":
    case "upgrade":
      return state.source === "link"
        ? inviteLinkHeading(state.workspace.name)
        : invitationHeading(state.inviterName, state.workspace.name, state.role);
    case "otherAccount":
      return invitationHeading(state.inviterName, state.workspace.name, state.role);
    case "expired":
      return "This invitation expired";
    case "revoked":
      return "This invitation is no longer valid";
    case "linkOff":
      return "This invite link no longer works";
    case "alreadyMember":
      return `You're already in ${state.workspace.name}`;
    case "joined":
      return `You joined ${state.workspace.name}`;
  }
}

export interface WorkspaceJoinViewProps {
  readonly state: WorkspaceJoinState;
  readonly service: URL;
  readonly providers: readonly AccountProvider[];
  readonly providersPending: boolean;
  readonly actionPending: boolean;
  readonly actionError: string | undefined;
  readonly accessRequestPendingId?: string;
  readonly onJoin: () => void;
  readonly onDecline: () => void;
  readonly onRequestAccess?: () => void;
  readonly onWithdrawAccessRequest?: () => void;
  readonly onOpenWorkspace: (workspaceId: string) => void;
  readonly onSignIn: (provider: AccountProvider) => void;
  readonly onUseAnotherAccount: () => void;
  readonly onUpgrade?: () => void;
  readonly onNotNow?: () => void;
}

/** Pure presentational view matching `WebWorkspaceJoin` (decision 0105) for email invitations and Invite links, including `upgrade`. */
export function WorkspaceJoinView({
  state,
  service,
  providers,
  providersPending,
  actionPending,
  actionError,
  accessRequestPendingId,
  onJoin,
  onDecline,
  onRequestAccess,
  onWithdrawAccessRequest,
  onOpenWorkspace,
  onSignIn,
  onUseAnotherAccount,
  onUpgrade,
  onNotNow,
}: WorkspaceJoinViewProps) {
  const heading = joinHeading(state);
  const viewer = state.kind === "signedOut" ? undefined : state.viewer;
  const showWorkspace =
    state.kind === "signedOut" ||
    state.kind === "ready" ||
    state.kind === "otherAccount" ||
    state.kind === "upgrade" ||
    state.kind === "alreadyMember" ||
    state.kind === "joined";
  const showPeople =
    state.kind === "signedOut" ||
    state.kind === "ready" ||
    state.kind === "otherAccount" ||
    state.kind === "upgrade";
  const showDisclosure = showPeople;

  return (
    <div className="flex min-h-dvh flex-col bg-surface-ground font-sans text-body text-fg antialiased">
      <header data-layout="plain">
        <Brand />
        <span className="flex-1" />
        {viewer && (
          <Link
            to="/"
            aria-label={`Signed in as ${viewer.email}`}
            className="flex items-center gap-2 text-body-sm font-normal text-fg-muted no-underline hover:text-fg"
          >
            <span
              aria-hidden="true"
              className="grid size-6 place-items-center rounded-capsule bg-fill-regular text-caption font-semibold text-fg"
            >
              {viewer.name.trim().slice(0, 1).toLocaleUpperCase() || "?"}
            </span>
            <span>{viewer.email}</span>
          </Link>
        )}
      </header>

      <main className="mx-0 flex w-full max-w-none flex-1 items-start justify-center px-4 pt-22 pb-12">
        <section
          aria-label={heading}
          className="ring-hairline box-border flex w-full max-w-105 flex-col items-center gap-6 rounded-panel bg-surface-card px-7 pt-8 pb-7 text-center shadow-rest ring-line-hair"
        >
          <div className="flex flex-col items-center gap-3.5">
            {showWorkspace ? (
              <div className="flex flex-col items-center gap-2">
                <span className="relative inline-grid size-13 place-items-center">
                  <InitialTile
                    name={state.workspace.name}
                    tone={WORKSPACE_TILE_TONE[state.workspace.color]}
                    className="size-13 text-headline"
                  />
                  {state.kind === "joined" && (
                    <span
                      aria-hidden="true"
                      className="absolute -right-1 -bottom-1 grid size-5 place-items-center rounded-capsule bg-status-done text-fg-on-primary ring-2 ring-surface-card"
                    >
                      <CheckBadgeIcon />
                    </span>
                  )}
                </span>
                <span className="text-body-lg font-semibold text-fg">{state.workspace.name}</span>
              </div>
            ) : (
              <span
                aria-hidden="true"
                className="grid size-12 place-items-center rounded-capsule bg-fill-regular text-fg-muted"
              >
                {state.kind === "expired" ? (
                  <Clock className="size-5.5" strokeWidth={1.8} />
                ) : state.kind === "linkOff" ? (
                  <LinkOffIcon />
                ) : (
                  <MailOffIcon />
                )}
              </span>
            )}

            <div className="flex flex-col gap-1.5">
              <h1 className="m-0 text-headline font-semibold tracking-[-0.01em] text-fg">
                {heading}
              </h1>
              {state.kind === "expired" && (
                <p className="m-0 text-body-lg text-fg-muted">
                  Ask {state.inviterName} for a new one.
                </p>
              )}
            </div>
          </div>

          {showPeople && (
            <div className="flex items-center gap-2.5">
              <span aria-hidden="true" className="flex">
                {memberAvatarSlots(state.members, state.workspace.memberCount).map(
                  (slot, index) => (
                    <span
                      key={slot.id}
                      className={cn(
                        "grid size-6.5 place-items-center rounded-capsule text-caption font-semibold ring-2 ring-surface-card",
                        index > 0 && "-ml-1.5",
                        slot.overflow ? "bg-fill-regular text-fg-muted" : "bg-fill-strong text-fg",
                      )}
                    >
                      {slot.label}
                    </span>
                  ),
                )}
              </span>
              <span className="text-body text-fg-muted">
                {memberPresenceSummary(state.members, state.workspace.memberCount)}
              </span>
            </div>
          )}

          {state.kind === "otherAccount" && (
            <div role="status" className={OTHER_ACCOUNT_NOTICE_CLASS}>
              <NoticeIcon tone="active" />
              <p className="m-0 text-body-sm text-fg">
                This invitation was sent to {state.invitedEmail}. You&apos;re signed in as{" "}
                {state.viewer.email}.
              </p>
            </div>
          )}

          {state.kind === "upgrade" && (
            <div role="status" className={UPGRADE_NOTICE_CLASS}>
              <NoticeIcon tone="accent" />
              <p className="m-0 text-body-sm text-fg">
                {state.joinedWorkspaceName
                  ? `You're already a member of ${state.joinedWorkspaceName}. On Free, you can join one other Workspace as a Member.`
                  : "On Free, you can join one other Workspace as a Member."}
              </p>
            </div>
          )}

          {actionError && (
            <Alert variant="destructive" className="self-stretch text-left">
              <AlertDescription>{actionError}</AlertDescription>
            </Alert>
          )}

          {state.kind === "signedOut" && (
            <div className="flex flex-col gap-2.5 self-stretch">
              <h2 className="m-0 text-body font-semibold text-fg">Sign in to join</h2>
              <div className="flex flex-col gap-2">
                {providersPending && <Skeleton className="h-10 w-full rounded-capsule" />}
                {providers.map((provider) => {
                  const { label, icon, variant } = PROVIDERS[provider];
                  return (
                    <Button
                      key={provider}
                      type="button"
                      variant={variant}
                      size="large"
                      leftIcon={icon}
                      className={
                        variant === "accent"
                          ? "gap-2.5 text-body-lg font-semibold [&_svg]:size-4"
                          : "gap-2.5 text-body-lg font-medium [&_svg]:size-4"
                      }
                      onClick={() => onSignIn(provider)}
                    >
                      <span>{label}</span>
                    </Button>
                  );
                })}
              </div>
              {state.source === "invitation" && (
                <p className="m-0 text-body-sm text-fg-subtle">
                  Invitation for {state.invitedEmail}
                </p>
              )}
            </div>
          )}

          {state.kind === "ready" && (
            <div className="flex flex-col gap-1 self-stretch">
              <Button
                type="button"
                variant="accent"
                size="large"
                loading={actionPending}
                className="text-body-lg font-semibold"
                onClick={onJoin}
              >
                Join {state.workspace.name}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="regular"
                disabled={actionPending}
                className="text-fg-muted"
                onClick={onDecline}
              >
                Decline
              </Button>
            </div>
          )}

          {state.kind === "otherAccount" && (
            <div className="flex flex-col gap-1 self-stretch">
              <Button
                type="button"
                variant="accent"
                size="large"
                loading={actionPending}
                className="text-body-lg font-semibold"
                onClick={onJoin}
              >
                Join as {state.viewer.email}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="regular"
                disabled={actionPending}
                className="text-fg-muted"
                onClick={onUseAnotherAccount}
              >
                Use another account
              </Button>
            </div>
          )}

          {state.kind === "upgrade" && (
            <div className="flex flex-col gap-1 self-stretch">
              <Button
                type="button"
                variant="accent"
                size="large"
                className="text-body-lg font-semibold"
                onClick={onUpgrade}
              >
                Upgrade to join
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="regular"
                className="text-fg-muted"
                onClick={onNotNow}
              >
                Not now
              </Button>
            </div>
          )}

          {(state.kind === "expired" || state.kind === "revoked" || state.kind === "linkOff") && (
            <div className="flex flex-col gap-2 self-stretch">
              {accessRequestPendingId ? (
                <>
                  <p role="status" className="m-0 text-body text-fg-muted">
                    Request sent. You&apos;ll get access as soon as someone approves it.
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    size="large"
                    loading={actionPending}
                    className="text-body-lg font-medium"
                    onClick={onWithdrawAccessRequest}
                  >
                    Withdraw request
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  variant="accent"
                  size="large"
                  loading={actionPending}
                  className="text-body-lg font-semibold"
                  onClick={onRequestAccess}
                >
                  Request access
                </Button>
              )}
            </div>
          )}

          {state.kind === "alreadyMember" && (
            <div className="flex flex-col gap-1 self-stretch">
              <Button
                type="button"
                variant="accent"
                size="large"
                className="text-body-lg font-semibold"
                onClick={() => onOpenWorkspace(state.workspace.id)}
              >
                Open {state.workspace.name}
              </Button>
            </div>
          )}

          {state.kind === "joined" && (
            <p role="status" className="m-0 flex items-center gap-2 text-body text-fg-muted">
              <Spinner className="size-3.5" />
              Opening {state.workspace.name}…
            </p>
          )}

          {showDisclosure && (
            <p className="m-0 self-stretch border-t border-line-hair pt-4 text-body-sm text-fg-subtle">
              You&apos;ll see every Task, Document, Design, and published evidence here, including
              what already exists.
            </p>
          )}
        </section>
      </main>

      <footer className="flex justify-center gap-1.5 p-5 text-body-sm text-fg-subtle">
        Server · {isOfficial(service) ? "Official" : service.host}
      </footer>
    </div>
  );
}

const route = getRouteApi("/join/$token");

/** Route container for `/join/$token`: works on both Web and Desktop (opened via deep link). */
export function WorkspaceJoinPage() {
  const { token } = route.useParams();
  const search = route.useSearch();
  const context = route.useRouteContext();
  const bridge = useDesktopBridge();
  const service = selectedService(search) ?? (bridge ? readDesktopService(bridge) : undefined);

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

  const authRevision = isDesktop
    ? desktopAccount.data?.kind === "signed_in"
      ? desktopAccount.data.account.email
      : "signed-out"
    : (browserSession.data?.user.id ?? "signed-out");

  const api: WorkspacesApi =
    isDesktop && bridge?.cloud
      ? createWorkspacesApi({ origin: service.origin, fetch: desktopProxyFetch(bridge.cloud) })
      : createWorkspacesApi({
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
  const accept = useAcceptInvitation(api);
  const joinLink = useJoinByInviteLink(api);
  const decline = useDeclineInvitation(api);
  const createAccessRequest = useCreateAccessRequest(api);
  const withdrawAccessRequest = useWithdrawAccessRequest(api);
  const [localRequestId, setLocalRequestId] = useState<string | undefined>(undefined);

  const isDeadToken = isLink
    ? linkPreview.data?.status === "linkOff"
    : invitationPreview.data?.status === "expired" || invitationPreview.data?.status === "revoked";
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

  async function openWorkspace(workspaceId: string) {
    if (localEnvironmentId) {
      await navigate({
        to: "/computers/$environmentId",
        params: { environmentId: localEnvironmentId },
        search: { workspaces: workspaceId },
        replace: true,
      });
      return;
    }
    try {
      const envs = await queryClient.ensureQueryData(accountEnvironmentsQuery(service));
      const first = envs.environments[0];
      if (first) {
        await navigate({
          to: "/computers/$environmentId",
          params: { environmentId: first.id },
          search: { workspaces: workspaceId },
          replace: true,
        });
        return;
      }
    } catch {
      // Fall back to My computers when environments cannot be read.
    }
    await navigate({ to: "/", search: {}, replace: true });
  }

  async function openPlanUpgrade() {
    // Save this `/join/<token>` path and push history so returning after upgrading brings the person back for one-click Join.
    saveReturnPath(service, `${location.pathname}${location.searchStr}`);
    if (localEnvironmentId) {
      await navigate({
        to: "/computers/$environmentId",
        params: { environmentId: localEnvironmentId },
        search: { settings: "plan" },
      });
      return;
    }
    try {
      const envs = await queryClient.ensureQueryData(accountEnvironmentsQuery(service));
      const first = envs.environments[0];
      if (first) {
        await navigate({
          to: "/computers/$environmentId",
          params: { environmentId: first.id },
          search: { settings: "plan" },
        });
        return;
      }
    } catch {
      // Fall back to home with Plan settings when environments cannot be read.
    }
    await navigate({ to: "/", search: { settings: "plan" } });
  }

  async function leaveJoinPage() {
    if (localEnvironmentId) {
      await navigate({
        to: "/computers/$environmentId",
        params: { environmentId: localEnvironmentId },
        search: {},
        replace: true,
      });
      return;
    }
    await navigate({ to: "/", search: {}, replace: true });
  }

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
  const previewError = isLink
    ? linkPreview.isError || !linkPreview.data
    : invitationPreview.isError || !invitationPreview.data;
  const refetchPreview = async (): Promise<void> => {
    await (isLink ? linkPreview.refetch() : invitationPreview.refetch());
  };

  if (previewPending) {
    return (
      <div className="flex min-h-dvh flex-col bg-surface-ground font-sans text-body text-fg antialiased">
        <header data-layout="plain">
          <Brand />
        </header>
        <main className="mx-0 flex w-full max-w-none flex-1 items-start justify-center px-4 pt-22 pb-12">
          <section
            aria-label="Loading invitation"
            className="ring-hairline box-border flex w-full max-w-105 flex-col items-center gap-6 rounded-panel bg-surface-card px-7 pt-8 pb-7 text-center shadow-rest ring-line-hair"
          >
            <Skeleton className="size-13 rounded-tile" />
            <Skeleton className="h-7 w-64 rounded-inner" />
            <Skeleton className="h-10 w-full rounded-capsule" />
          </section>
        </main>
        <footer className="flex justify-center gap-1.5 p-5 text-body-sm text-fg-subtle">
          Server · {isOfficial(service) ? "Official" : service.host}
        </footer>
      </div>
    );
  }

  const state = isLink
    ? linkPreview.data
      ? deriveInviteLinkJoinState(linkPreview.data, joinedWorkspace, joinLimitHit)
      : undefined
    : invitationPreview.data
      ? deriveWorkspaceJoinState(invitationPreview.data, joinedWorkspace, joinLimitHit)
      : undefined;

  if (previewError || !state) {
    return (
      <div className="flex min-h-dvh flex-col bg-surface-ground font-sans text-body text-fg antialiased">
        <header data-layout="plain">
          <Brand />
        </header>
        <main className="mx-0 flex w-full max-w-none flex-1 items-start justify-center px-4 pt-22 pb-12">
          <section
            aria-label="Could not load invitation"
            className="ring-hairline box-border flex w-full max-w-105 flex-col items-center gap-5 rounded-panel bg-surface-card px-7 pt-8 pb-7 text-center shadow-rest ring-line-hair"
          >
            <h1 className="m-0 text-headline font-semibold text-fg">Could not load invitation</h1>
            <p className="m-0 text-body text-fg-muted">Check your connection and try again.</p>
            <Button
              type="button"
              variant="accent"
              size="large"
              className="w-full text-body-lg font-semibold"
              onClick={() => void refetchPreview()}
            >
              Try again
            </Button>
          </section>
        </main>
        <footer className="flex justify-center gap-1.5 p-5 text-body-sm text-fg-subtle">
          Server · {isOfficial(service) ? "Official" : service.host}
        </footer>
      </div>
    );
  }
  const providers: readonly AccountProvider[] = isDesktop
    ? ["github", "google"]
    : metadata.data?.ok
      ? metadata.data.metadata.providers
      : [];

  function handleJoinSuccess({
    workspace,
  }: {
    readonly workspace: {
      readonly id: string;
      readonly name: string;
      readonly color: WorkspaceColor;
      readonly memberCount: number;
    };
  }) {
    setJoinedWorkspace({
      id: workspace.id,
      name: workspace.name,
      color: workspace.color,
      memberCount: workspace.memberCount,
    });
  }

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
          if (isDesktop) {
            void bridge?.signIn("github");
            return;
          }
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
          joinLink.mutate({ token }, { onSuccess: handleJoinSuccess, onError });
        } else {
          accept.mutate({ token }, { onSuccess: handleJoinSuccess, onError });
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
        if (isDesktop) {
          void bridge?.signIn(provider);
          return;
        }
        // Save the full `/join/<token>?service=...` path so OAuth handoff on `/` returns right back here.
        saveReturnPath(service, `${location.pathname}${location.searchStr}`);
        leaveApp(signInHref(service, provider));
      }}
      onUseAnotherAccount={() => {
        setActionError(undefined);
        setJoinLimitHit(false);
        if (isDesktop) {
          clearSessionInviteLinkSecrets(queryClient, service.origin);
          void bridge?.signOut().then(() => refetchPreview());
          return;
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
