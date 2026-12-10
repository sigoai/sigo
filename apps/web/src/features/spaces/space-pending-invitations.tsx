import { SPACE_ERROR_CODES, type Space, type SpaceInvitation } from "@sigo/spaces/contract";
import {
  spaceErrorCode,
  useCreateInvitations,
  useResendInvitation,
  useRevokeInvitation,
  type SpacesApi,
} from "@sigo/spaces/headless";
import { Mail } from "lucide-react";

import { Button, cn, toast } from "../../ui/index.ts";
import {
  filterInvitations,
  invitationExpiryLabel,
  isInvitationExpiringSoon,
} from "./space-invitations.ts";
import { ROLE_LABEL } from "./space-members.ts";

// Pending invitations list for Space settings > Members > Pending (board DeskBoardMembers, decision 0105, SIGO-583).
// Shows invitee email, inviter, role, expiry (highlighted in `status-attention` under 24 hours), Resend, and Revoke
// with an Undo toast.

export function SpacePendingInvitations({
  api,
  space,
  invitations,
  query,
  now,
}: {
  api: SpacesApi;
  space: Space;
  invitations: readonly SpaceInvitation[];
  query: string;
  now: number;
}) {
  const resend = useResendInvitation(api);
  const revoke = useRevokeInvitation(api);
  const reinvite = useCreateInvitations(api);
  const rows = filterInvitations(invitations, query);

  function handleResend(invitation: SpaceInvitation) {
    resend.mutate(
      { id: space.id, invitationId: invitation.id },
      {
        onSuccess: () => {
          toast.success(`Resent invitation to ${invitation.email}`);
        },
        onError: (error) => {
          const message =
            spaceErrorCode(error) === SPACE_ERROR_CODES.invitationRateLimited
              ? "You've reached the daily invitation limit (50 per day)."
              : `Could not resend invitation to ${invitation.email}.`;
          toast.error(message);
        },
      },
    );
  }

  function handleRevoke(invitation: SpaceInvitation) {
    revoke.mutate(
      { id: space.id, invitationId: invitation.id },
      {
        onSuccess: (revoked) => {
          toast(`Revoked invitation for ${revoked.email}`, {
            action: {
              label: "Undo",
              onClick: () => {
                reinvite.mutate(
                  { id: space.id, emails: [revoked.email], role: revoked.role },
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
    </div>
  );
}
