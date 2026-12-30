import {
  WORKSPACE_ERROR_CODES,
  type Workspace,
  type WorkspaceAccessRequest,
  type WorkspaceInvitation,
  type WorkspaceInviteRole,
} from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  useApproveAccessRequest,
  useCreateInvitations,
  useDeclineAccessRequest,
  useResendInvitation,
  useRevokeInvitation,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { ChevronDown, Mail } from "lucide-react";
import { useState } from "react";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  toast,
} from "../../ui/index.ts";
import {
  filterInvitations,
  invitationExpiryLabel,
  isInvitationExpiringSoon,
  verboseTimeAgo,
} from "./workspace-invitations.ts";
import { ROLE_LABEL } from "./workspace-members.ts";

// Pending invitations and Access requests for Workspace settings > Members > Pending (board DeskWorkspaceMembers,
// decision 0105, SIGO-583 / SIGO-589). Invitations show invitee email, inviter, role, expiry (<24h attention),
// Resend, and Revoke with Undo; Access requests show requester, role select, Decline, and Approve.

function filterAccessRequests(
  requests: readonly WorkspaceAccessRequest[],
  query: string,
): WorkspaceAccessRequest[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...requests];
  return requests.filter((request) =>
    [request.requesterName, request.requesterEmail, request.message ?? ""].some((text) =>
      text.toLocaleLowerCase().includes(needle),
    ),
  );
}

export function WorkspacePendingInvitations({
  api,
  workspace,
  invitations,
  accessRequests,
  query,
  now,
}: {
  api: WorkspacesApi;
  workspace: Workspace;
  invitations: readonly WorkspaceInvitation[];
  accessRequests: readonly WorkspaceAccessRequest[];
  query: string;
  now: number;
}) {
  const resend = useResendInvitation(api);
  const revoke = useRevokeInvitation(api);
  const reinvite = useCreateInvitations(api);
  const approve = useApproveAccessRequest(api);
  const decline = useDeclineAccessRequest(api);
  const [requestRoles, setRequestRoles] = useState<Record<string, WorkspaceInviteRole>>({});
  const rows = filterInvitations(invitations, query);
  const requestRows = filterAccessRequests(accessRequests, query);

  function handleResend(invitation: WorkspaceInvitation) {
    resend.mutate(
      { id: workspace.id, invitationId: invitation.id },
      {
        onSuccess: () => {
          toast.success(`Resent invitation to ${invitation.email}`);
        },
        onError: (error) => {
          if (workspaceErrorCode(error) === WORKSPACE_ERROR_CODES.invitationRateLimited) {
            toast.error("You've reached the daily invitation limit (50 per day).");
            return;
          }
          toast.error(`Could not resend invitation to ${invitation.email}.`, {
            action: { label: "Retry", onClick: () => handleResend(invitation) },
          });
        },
      },
    );
  }

  function handleRevoke(invitation: WorkspaceInvitation) {
    revoke.mutate(
      { id: workspace.id, invitationId: invitation.id },
      {
        onSuccess: (revoked) => {
          toast(`Revoked invitation for ${revoked.email}`, {
            action: {
              label: "Undo",
              onClick: () => {
                reinvite.mutate(
                  { id: workspace.id, emails: [revoked.email], role: revoked.role },
                  {
                    onSuccess: () => {
                      toast.success(`Restored invitation for ${revoked.email}`);
                    },
                    onError: () => {
                      toast.error(`Could not restore invitation for ${revoked.email}.`);
                    },
                  },
                );
              },
            },
          });
        },
        onError: () => {
          toast.error(`Could not revoke invitation for ${invitation.email}.`);
        },
      },
    );
  }

  function handleApproveRequest(request: WorkspaceAccessRequest, role: WorkspaceInviteRole) {
    approve.mutate(
      { id: workspace.id, requestId: request.id, role },
      {
        onSuccess: () => {
          toast.success(`Added ${request.requesterName} to ${workspace.name}`);
        },
        onError: (error) => {
          const code = workspaceErrorCode(error);
          if (code === WORKSPACE_ERROR_CODES.accessRequestAlreadyDecided) {
            toast("This request was already handled.");
            return;
          }
          if (code === WORKSPACE_ERROR_CODES.larkVerificationRequired) {
            toast.error(
              `Ask ${request.requesterName} to verify with Lark before approving this request.`,
            );
            return;
          }
          if (code === WORKSPACE_ERROR_CODES.joinLimitReached) {
            toast.error(`${request.requesterName} needs to upgrade to join as a Member.`);
            return;
          }
          toast.error(`Could not approve ${request.requesterName}’s request.`);
        },
      },
    );
  }

  function handleDeclineRequest(request: WorkspaceAccessRequest) {
    decline.mutate(
      { id: workspace.id, requestId: request.id },
      {
        onSuccess: () => {
          toast(`Declined ${request.requesterName}’s request`);
        },
        onError: (error) => {
          if (workspaceErrorCode(error) === WORKSPACE_ERROR_CODES.accessRequestAlreadyDecided) {
            toast("This request was already handled.");
            return;
          }
          toast.error(`Could not decline ${request.requesterName}’s request.`);
        },
      },
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <h2 className="m-0 text-label font-semibold text-fg-subtle">Invitations</h2>
      {rows.length > 0 ? (
        <ul
          aria-label="Pending invitations"
          className="m-0 list-none border-t border-line-hair p-0"
        >
          {rows.map((invitation) => {
            const expiry = invitationExpiryLabel(invitation.expiresAt, now);
            const soon = isInvitationExpiringSoon(invitation.expiresAt, now);
            const roleLabel = ROLE_LABEL[invitation.role];
            const busy =
              (resend.isPending && resend.variables.invitationId === invitation.id) ||
              (revoke.isPending && revoke.variables.invitationId === invitation.id);
            return (
              <li
                key={invitation.id}
                aria-label={`${invitation.email}, invitation, ${expiry.toLowerCase()}`}
                className="flex min-h-13 items-center gap-3 not-first:border-t not-first:border-line-hair"
              >
                <span
                  aria-hidden="true"
                  className="grid size-7 flex-none place-items-center rounded-capsule border border-dashed border-line-control text-fg-subtle"
                >
                  <Mail className="size-3.5" strokeWidth={1.5} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-px">
                  <span className="truncate text-body font-medium">{invitation.email}</span>
                  <span className="truncate text-label text-fg-subtle">
                    Invited by {invitation.invitedBy.name} · {roleLabel}
                  </span>
                </span>
                <span
                  className={cn(
                    "w-30 flex-none text-right text-label whitespace-nowrap",
                    soon ? "text-status-attention" : "text-fg-subtle",
                  )}
                >
                  {expiry}
                </span>
                {invitation.canRevoke && (
                  <>
                    <Button
                      type="button"
                      size="small"
                      variant="secondary"
                      disabled={busy}
                      className="h-7 flex-none rounded-capsule bg-fill-strong px-3 text-label font-medium text-fg"
                      onClick={() => handleResend(invitation)}
                    >
                      Resend
                    </Button>
                    <Button
                      type="button"
                      size="small"
                      variant="secondary"
                      disabled={busy}
                      className="h-7 flex-none rounded-capsule bg-fill-strong px-3 text-label font-medium text-fg"
                      onClick={() => handleRevoke(invitation)}
                    >
                      Revoke
                    </Button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p role="status" className="m-0 border-t border-line-hair pt-3 text-label text-fg-subtle">
          {query.trim().length > 0
            ? "No pending invitations match this filter."
            : "No pending invitations."}
        </p>
      )}

      <h2 className="m-0 mt-2.5 text-label font-semibold text-fg-subtle">Access requests</h2>
      {requestRows.length > 0 ? (
        <ul aria-label="Access requests" className="m-0 list-none border-t border-line-hair p-0">
          {requestRows.map((request) => {
            const role = requestRoles[request.id] ?? "member";
            const roleLabel = ROLE_LABEL[role];
            const ago = verboseTimeAgo(request.createdAt, now);
            const busy =
              (approve.isPending && approve.variables.requestId === request.id) ||
              (decline.isPending && decline.variables.requestId === request.id);
            return (
              <li
                key={request.id}
                aria-label={`${request.requesterName}, Access request, ${ago}`}
                className="flex min-h-13 items-center gap-3 not-first:border-t not-first:border-line-hair"
              >
                <span
                  aria-hidden="true"
                  className="grid size-7 flex-none place-items-center rounded-capsule bg-fill-strong text-label font-semibold text-fg"
                >
                  {request.requesterName.slice(0, 1).toLocaleUpperCase() || "?"}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-px">
                  <span className="truncate text-body font-medium">{request.requesterName}</span>
                  <span className="truncate text-label text-fg-subtle">
                    {request.requesterEmail} · asked {ago}
                  </span>
                  {request.message && (
                    <span className="truncate text-label text-fg-muted">“{request.message}”</span>
                  )}
                </span>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Role for ${request.requesterName}: ${roleLabel}`}
                      className="inline-flex h-7 w-23 flex-none cursor-pointer items-center justify-between rounded-capsule border-0 bg-fill-strong px-2.5 text-label font-medium text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-60"
                    >
                      <span>{roleLabel}</span>
                      <ChevronDown aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" aria-label={`Role for ${request.requesterName}`}>
                    <DropdownMenuRadioGroup
                      value={role}
                      onValueChange={(next) => {
                        if (next === "member" || next === "guest") {
                          setRequestRoles((current) => ({ ...current, [request.id]: next }));
                        }
                      }}
                    >
                      <DropdownMenuRadioItem value="member">Member</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="guest">Guest</DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  disabled={busy}
                  className="h-7 flex-none rounded-capsule bg-fill-strong px-3 text-label font-medium text-fg"
                  onClick={() => handleDeclineRequest(request)}
                >
                  Decline
                </Button>
                <Button
                  type="button"
                  size="small"
                  variant="primary"
                  disabled={busy}
                  className="h-7 flex-none rounded-capsule px-3 text-label font-semibold"
                  onClick={() => handleApproveRequest(request, role)}
                >
                  Approve
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p role="status" className="m-0 border-t border-line-hair pt-3 text-label text-fg-subtle">
          {query.trim().length > 0
            ? "No access requests match this filter."
            : "No pending access requests."}
        </p>
      )}
    </div>
  );
}
