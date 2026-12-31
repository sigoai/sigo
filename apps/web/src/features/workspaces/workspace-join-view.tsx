import { Link } from "@tanstack/react-router";
import { Clock } from "lucide-react";

import {
  Alert,
  AlertDescription,
  Button,
  InitialTile,
  Skeleton,
  Spinner,
  cn,
} from "../../ui/index.ts";
import { Brand } from "../account/account-chrome.tsx";
import { isOfficial } from "../account/service-choice.ts";
import { PROVIDERS } from "../account/sign-in-providers.tsx";
import type { WorkspaceJoinViewProps } from "./workspace-join-chrome.tsx";
import {
  CheckBadgeIcon,
  LinkOffIcon,
  MailOffIcon,
  NoticeIcon,
  OTHER_ACCOUNT_NOTICE_CLASS,
  UPGRADE_NOTICE_CLASS,
  WORKSPACE_TILE_TONE,
  joinHeading,
} from "./workspace-join-chrome.tsx";
import { memberAvatarSlots, memberPresenceSummary } from "./workspace-join-state.ts";

export function WorkspaceJoinView({
  state,
  service,
  providers,
  providersPending,
  actionPending,
  verification,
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
            aria-label={`Signed in as ${viewer.email || viewer.name}`}
            className="flex items-center gap-2 text-label font-normal text-fg-muted no-underline hover:text-fg"
          >
            <span
              aria-hidden="true"
              className="grid size-6 place-items-center rounded-capsule bg-fill-regular text-caption font-semibold text-fg"
            >
              {viewer.name.trim().slice(0, 1).toLocaleUpperCase() || "?"}
            </span>
            <span>{viewer.email || viewer.name}</span>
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
              <p className="m-0 text-label leading-4.5 text-fg">
                This invitation was sent to {state.invitedEmail}. You&apos;re signed in as{" "}
                {state.viewer.email || state.viewer.name}.
              </p>
            </div>
          )}

          {state.kind === "upgrade" && (
            <div role="status" className={UPGRADE_NOTICE_CLASS}>
              <NoticeIcon tone="accent" />
              <p className="m-0 text-label leading-4.5 text-fg">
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
                        variant === "primary"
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
                <p className="m-0 text-label leading-4.5 text-fg-subtle">
                  Invitation for {state.invitedEmail}
                </p>
              )}
            </div>
          )}

          {state.kind === "ready" && (
            <div className="flex flex-col gap-1 self-stretch">
              <Button
                type="button"
                variant="primary"
                size="large"
                loading={actionPending}
                className="text-body-lg font-semibold"
                onClick={onJoin}
              >
                {verification ?? "Join " + state.workspace.name}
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
                variant="primary"
                size="large"
                loading={actionPending}
                className="text-body-lg font-semibold"
                onClick={onJoin}
              >
                {verification ?? "Join as " + (state.viewer.email || state.viewer.name)}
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
                variant="primary"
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
                  variant="primary"
                  size="large"
                  loading={actionPending}
                  className="text-body-lg font-semibold"
                  onClick={onRequestAccess}
                >
                  {verification ?? "Request access"}
                </Button>
              )}
            </div>
          )}

          {state.kind === "alreadyMember" && (
            <div className="flex flex-col gap-1 self-stretch">
              <Button
                type="button"
                variant="primary"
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
            <p className="m-0 self-stretch border-t border-line-hair pt-4 text-label leading-4.5 text-fg-subtle">
              You&apos;ll see every Task, Document, Design, and published evidence here, including
              what already exists.
            </p>
          )}
        </section>
      </main>

      <footer className="flex justify-center gap-1.5 p-5 text-label text-fg-subtle">
        Server · {isOfficial(service) ? "Official" : service.host}
      </footer>
    </div>
  );
}
