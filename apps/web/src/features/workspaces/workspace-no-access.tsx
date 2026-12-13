import { clearServiceAccountQueries } from "@sigo/accounts/headless";
import {
  ACCESS_REQUEST_MESSAGE_MAX_LENGTH,
  WORKSPACE_ERROR_CODES,
  type AccessRequestTarget,
} from "@sigo/workspaces/contract";
import {
  clearSessionInviteLinkSecrets,
  workspaceErrorCode,
  useAccessRequestStatus,
  useCreateAccessRequest,
  useWithdrawAccessRequest,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { Lock, Mail } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { Alert, AlertDescription, Button, toast } from "../../ui/index.ts";
import { signOut } from "../account/account-api.ts";
import { saveReturnPath, useBrowserAccountSession } from "../account/account-session.ts";
import { useAccountScope } from "../account/account-transport.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useDesktopAccount } from "../desktop/use-desktop.ts";

// DeskWorkspaceNoAccess states (decision 0105, ADR-0052):
// - `request`: non-member opens a link to a Workspace / Task / Document / Design without disclosing Workspace or item names.
// - `pending`: non-member has an open Access request and can withdraw it.
// - `removed`: membership ended while the Workspace was open; does not disclose removal vs Workspace deletion.

function requestAccessErrorMessage(error: unknown): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.accessRequestRateLimited:
      return "You can only request access to this Workspace once every 24 hours.";
    case WORKSPACE_ERROR_CODES.notFound:
      return "This link is no longer valid.";
    default:
      return "Could not send your request. Try again.";
  }
}

export function WorkspaceNoAccessRemoved({
  workspaceName,
  onGoToInbox,
}: {
  workspaceName: string | undefined;
  onGoToInbox: () => void;
}) {
  const title = workspaceName
    ? `You no longer have access to ${workspaceName}`
    : "You no longer have access";
  const mainLabel = workspaceName ? `No access to ${workspaceName}` : "No access";
  return (
    <div data-slot="workspaces-view" className="workspaces-view">
      {/* Empty top-bar spacer matching DeskWorkspaceNoAccess: no Workspace top bar once access ends. */}
      <div aria-hidden="true" className="h-13 flex-none" />
      <main
        aria-label={mainLabel}
        className="ring-hairline m-0 mr-2 mb-2 ml-3 flex min-h-0 max-w-none flex-1 items-center justify-center overflow-hidden rounded-panel bg-surface-card p-0 shadow-rest ring-line-hair"
      >
        <section
          aria-labelledby="workspace-no-access-title"
          className="flex w-100 max-w-full flex-col items-center gap-4 px-6 pb-18 text-center"
        >
          <span
            aria-hidden="true"
            className="grid size-12 place-items-center rounded-capsule bg-fill-regular text-fg-muted"
          >
            <Lock className="size-5.5" />
          </span>
          <h1 id="workspace-no-access-title" className="m-0 text-title-lg font-semibold text-fg">
            {title}
          </h1>
          <Button
            type="button"
            variant="accent"
            className="h-8.5 rounded-capsule px-4.5 font-semibold"
            onClick={onGoToInbox}
          >
            Go to Inbox
          </Button>
        </section>
      </main>
    </div>
  );
}

export interface WorkspaceNoAccessRequestCardProps {
  readonly state: "request" | "pending";
  readonly viewerEmail: string | undefined;
  readonly message: string;
  readonly submitting: boolean;
  readonly withdrawing: boolean;
  readonly error: string | undefined;
  readonly onMessageChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onWithdraw: () => void;
  readonly onSwitchAccount: () => void;
}

/** Pure presentational card matching `DeskWorkspaceNoAccess` `request` and `pending` states (decision 0105). */
export function WorkspaceNoAccessRequestCard({
  state,
  viewerEmail,
  message,
  submitting,
  withdrawing,
  error,
  onMessageChange,
  onSubmit,
  onWithdraw,
  onSwitchAccount,
}: WorkspaceNoAccessRequestCardProps) {
  const titleId = useId();
  const messageId = useId();
  const pending = state === "pending";

  return (
    <div data-slot="workspaces-view" className="workspaces-view">
      {/* Empty top-bar spacer matching DeskWorkspaceNoAccess: no Workspace top bar without access. */}
      <div aria-hidden="true" className="h-13 flex-none" />
      <main
        aria-label="No access"
        className="ring-hairline m-0 mr-2 mb-2 ml-3 flex min-h-0 max-w-none flex-1 items-center justify-center overflow-hidden rounded-panel bg-surface-card p-0 shadow-rest ring-line-hair"
      >
        <section
          aria-labelledby={titleId}
          className="flex w-100 max-w-full flex-col items-center gap-4 px-6 pb-18 text-center"
        >
          <span
            aria-hidden="true"
            className="grid size-12 place-items-center rounded-capsule bg-fill-regular text-fg-muted"
          >
            {pending ? <Mail className="size-5.5" /> : <Lock className="size-5.5" />}
          </span>

          <div className="flex flex-col gap-1.5">
            <h1 id={titleId} className="m-0 text-title-lg font-semibold text-fg">
              {pending ? "Request sent" : "You need access"}
            </h1>
            <p className="m-0 text-body text-fg-muted">
              {pending
                ? "You'll get access as soon as someone approves it."
                : "Ask to join the Workspace this belongs to. Your request goes to the people who can invite."}
            </p>
          </div>

          {error && (
            <Alert variant="destructive" className="w-full text-left">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {pending ? (
            <>
              <Button
                type="button"
                variant="secondary"
                loading={withdrawing}
                className="h-8.5 rounded-capsule bg-fill-regular px-4 font-medium text-fg"
                onClick={onWithdraw}
              >
                Withdraw request
              </Button>
              {viewerEmail && (
                <p className="m-0 text-label text-fg-subtle">Signed in as {viewerEmail}</p>
              )}
            </>
          ) : (
            <>
              <form
                aria-label="Request access"
                className="m-0 flex w-full flex-col items-center gap-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  onSubmit();
                }}
              >
                <label htmlFor={messageId} className="flex w-full flex-col gap-1.5 text-left">
                  <span className="text-label text-fg-subtle">Message (optional)</span>
                  <textarea
                    id={messageId}
                    rows={3}
                    maxLength={ACCESS_REQUEST_MESSAGE_MAX_LENGTH}
                    value={message}
                    disabled={submitting}
                    onChange={(event) => onMessageChange(event.target.value)}
                    placeholder="Add a note for the people who can invite"
                    className="box-border h-18 w-full resize-none rounded-inner border-0 bg-surface-card px-2.5 py-2 font-sans text-body text-fg ring-1 ring-line-input outline-none ring-inset placeholder:text-fg-subtle focus-visible:ring-line-focus disabled:opacity-60"
                  />
                </label>
                <Button
                  type="submit"
                  variant="accent"
                  loading={submitting}
                  className="h-8.5 rounded-capsule px-4.5 font-semibold"
                >
                  Request access
                </Button>
              </form>
              {viewerEmail && (
                <p className="m-0 text-label text-fg-subtle">
                  Signed in as {viewerEmail} ·{" "}
                  <button
                    type="button"
                    onClick={onSwitchAccount}
                    className="cursor-pointer border-0 bg-transparent p-0 font-medium text-accent hover:underline"
                  >
                    Switch account
                  </button>
                </p>
              )}
            </>
          )}
        </section>
      </main>
    </div>
  );
}

/** Stateful `DeskWorkspaceNoAccess` container for non-member resource links (`request` and `pending` states). */
export function WorkspaceNoAccessRequest({
  api,
  target,
  onAccessGranted,
}: {
  readonly api: WorkspacesApi;
  readonly target: AccessRequestTarget;
  readonly onAccessGranted: () => void;
}) {
  const { host, service } = useAccountScope();
  const bridge = useDesktopBridge();
  const desktopAccount = useDesktopAccount();
  const browserSession = useBrowserAccountSession(host ? undefined : service);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();

  const status = useAccessRequestStatus(api, target);
  const createRequest = useCreateAccessRequest(api);
  const withdrawRequest = useWithdrawAccessRequest(api);

  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [localPendingId, setLocalPendingId] = useState<string | undefined>(undefined);

  const viewerEmail = host
    ? desktopAccount.data?.kind === "signed_in"
      ? desktopAccount.data.account.email
      : undefined
    : browserSession.data?.user.email;

  const alreadyMember = status.data?.status === "alreadyMember";

  useEffect(() => {
    if (alreadyMember) onAccessGranted();
  }, [alreadyMember, onAccessGranted]);

  useEffect(() => {
    const onFocus = () => {
      void status.refetch();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [status]);

  const pendingRequestId =
    status.data?.status === "pending"
      ? status.data.id
      : status.data?.status === "none"
        ? undefined
        : localPendingId;

  function handleSubmit() {
    setError(undefined);
    const trimmed = message.trim();
    createRequest.mutate(
      { target, ...(trimmed.length > 0 && { message: trimmed }) },
      {
        onSuccess: (created) => {
          setLocalPendingId(created.id);
        },
        onError: (err) => {
          const code = workspaceErrorCode(err);
          if (code === WORKSPACE_ERROR_CODES.alreadyMember) {
            onAccessGranted();
            return;
          }
          if (code === WORKSPACE_ERROR_CODES.accessRequestAlreadyPending) {
            void status.refetch();
            return;
          }
          setError(requestAccessErrorMessage(err));
        },
      },
    );
  }

  function handleWithdraw() {
    if (!pendingRequestId) return;
    setError(undefined);
    withdrawRequest.mutate(
      { requestId: pendingRequestId },
      {
        onSuccess: () => {
          setLocalPendingId(undefined);
          toast("Request withdrawn");
        },
        onError: (err) => {
          if (workspaceErrorCode(err) === WORKSPACE_ERROR_CODES.accessRequestAlreadyDecided) {
            void status.refetch();
            onAccessGranted();
            return;
          }
          setError("Could not withdraw your request. Try again.");
        },
      },
    );
  }

  function handleSwitchAccount() {
    if (host) {
      if (service) clearSessionInviteLinkSecrets(queryClient, service.origin);
      void bridge?.signOut();
      return;
    }
    if (!service) return;
    const returnPath = `${location.pathname}${location.searchStr}`;
    saveReturnPath(service, returnPath);
    void signOut(service)
      .catch(() => {
        // Local token is cleared even when the remote sign-out call fails.
      })
      .then(async () => {
        clearSessionInviteLinkSecrets(queryClient, service.origin);
        await clearServiceAccountQueries(queryClient, service.origin);
        await navigate({ to: "/login", search: { redirect: returnPath }, replace: true });
      });
  }

  return (
    <WorkspaceNoAccessRequestCard
      state={pendingRequestId ? "pending" : "request"}
      viewerEmail={viewerEmail}
      message={message}
      submitting={createRequest.isPending}
      withdrawing={withdrawRequest.isPending}
      error={error}
      onMessageChange={setMessage}
      onSubmit={handleSubmit}
      onWithdraw={handleWithdraw}
      onSwitchAccount={handleSwitchAccount}
    />
  );
}
