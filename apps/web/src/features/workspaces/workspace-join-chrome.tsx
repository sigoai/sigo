import type { AccountProvider } from "@sigo/accounts/contract";
import { WORKSPACE_ERROR_CODES, type WorkspaceColor } from "@sigo/workspaces/contract";
import { workspaceErrorCode } from "@sigo/workspaces/headless";

import { Button, Skeleton, type InitialTileTone } from "../../ui/index.ts";
import { Brand } from "../account/account-chrome.tsx";
import {
  invitationHeading,
  inviteLinkHeading,
  type WorkspaceJoinState,
} from "./workspace-join-state.ts";

export const WORKSPACE_TILE_TONE: Record<WorkspaceColor, InitialTileTone> = {
  "tile-1": 1,
  "tile-2": 2,
  "tile-3": 3,
  "tile-4": 4,
};

// oxlint-disable-next-line sigo/blue-in-progress-only -- WebWorkspaceJoin board uses status-active-dim for the otherAccount notice (decision 0105)
const OTHER_ACCOUNT_BG = "bg-status-active-dim";
export const OTHER_ACCOUNT_NOTICE_CLASS = `flex items-start gap-2.5 self-stretch rounded-card ${OTHER_ACCOUNT_BG} px-3.5 py-3 text-left`;
// oxlint-disable-next-line sigo/blue-in-progress-only -- WebWorkspaceJoin board uses status-active for the otherAccount notice icon (decision 0105)
const OTHER_ACCOUNT_ICON_CLASS = "mt-px flex-none text-status-active";

export const JOINED_REDIRECT_DELAY_MS = 600;

export function browserAuthFetch(
  token: string | undefined,
): (request: Request) => Promise<Response> {
  if (!token) return (request) => fetch(request);
  return (request) => {
    const headers = new Headers(request.headers);
    headers.set("Authorization", `Bearer ${token}`);
    return fetch(new Request(request, { headers }));
  };
}

export function CheckBadgeIcon() {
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

export function MailOffIcon() {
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

export function LinkOffIcon() {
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

export const UPGRADE_NOTICE_CLASS =
  "flex items-start gap-2.5 self-stretch rounded-card bg-accent-dim px-3.5 py-3 text-left";
export const UPGRADE_ICON_CLASS = "mt-px flex-none text-accent";

export function NoticeIcon({ tone = "active" }: { readonly tone?: "active" | "accent" }) {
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

export function acceptFailureMessage(error: unknown): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.larkVerificationRequired:
      return "Verify your company in Lark to join as a Member.";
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

export function requestAccessFailureMessage(error: unknown): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.accessRequestRateLimited:
      return "You can only request access to this Workspace once every 24 hours.";
    case WORKSPACE_ERROR_CODES.notFound:
      return "This invitation is no longer valid.";
    default:
      return "Could not request access. Try again.";
  }
}

export function joinHeading(state: WorkspaceJoinState): string {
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

export function WorkspaceJoinLoading({ serverLabel }: { readonly serverLabel: string }) {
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
      <footer className="flex justify-center gap-1.5 p-5 text-label text-fg-subtle">
        Server · {serverLabel}
      </footer>
    </div>
  );
}

export function WorkspaceJoinPreviewError({
  serverLabel,
  onRetry,
}: {
  readonly serverLabel: string;
  readonly onRetry: () => void;
}) {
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
            variant="primary"
            size="large"
            className="w-full text-body-lg font-semibold"
            onClick={onRetry}
          >
            Try again
          </Button>
        </section>
      </main>
      <footer className="flex justify-center gap-1.5 p-5 text-label text-fg-subtle">
        Server · {serverLabel}
      </footer>
    </div>
  );
}

export interface WorkspaceJoinViewProps {
  readonly state: WorkspaceJoinState;
  readonly service: URL;
  readonly providers: readonly AccountProvider[];
  readonly providersPending: boolean;
  readonly actionPending: boolean;
  readonly verification?: string;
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
