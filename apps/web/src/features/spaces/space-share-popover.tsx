import {
  SPACE_ERROR_CODES,
  type AssignableSpaceRole,
  type Space,
  type SpaceAccessRequest,
  type SpaceInviteRole,
  type SpaceMember,
} from "@sigo/spaces/contract";
import {
  spaceErrorCode,
  useApproveAccessRequest,
  useDeclineAccessRequest,
  useResendInvitation,
  useRevokeInvitation,
  useSetSpaceMemberRole,
  useSpaceAccessRequests,
  useSpaceCollaborators,
  useSpaceInvitations,
  useSpaceMembers,
  type SpacesApi,
} from "@sigo/spaces/headless";
import { useRef, useState } from "react";

import { Popover, PopoverAnchor, PopoverContent, toast } from "../../ui/index.ts";
import { spaceFailureMessage } from "./space-copy.ts";
import { SpaceInviteLinkControl } from "./space-invite-link.tsx";
import { DemoteGuestPopover, RemoveMemberDialog } from "./space-member-dialogs.tsx";
import { SpaceShareCard, SpaceShareTopBarControls } from "./space-share-card.tsx";
import { buildSharePeopleRows, type PendingShareInvite } from "./space-share.ts";
import { useSpaceShareDraft } from "./use-space-share-draft.ts";

// Stateful Space topbar Share popover (board DeskWorkspaceShare, decision 0105, SIGO-587).
// Hosts the topbar avatar stack + Invite button, invite draft hook, Owner role changes & removal,
// pending invitation Resend/Revoke with Undo, and Manage members navigation.

export function SpaceSharePopover({
  api,
  space,
  onManageMembers,
}: {
  readonly api: SpacesApi;
  readonly space: Space;
  readonly onManageMembers: () => void;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [removing, setRemoving] = useState<SpaceMember | undefined>(undefined);
  const [demotingAccountId, setDemotingAccountId] = useState<string | undefined>(undefined);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [requestRoles, setRequestRoles] = useState<Record<string, SpaceInviteRole>>({});

  const membersQuery = useSpaceMembers(api, space.id);
  const invitationsQuery = useSpaceInvitations(api, space.id, {
    enabled: open && space.canInvite,
  });
  const accessRequestsQuery = useSpaceAccessRequests(api, space.id, {
    enabled: open && space.canInvite,
  });
  const collaboratorsQuery = useSpaceCollaborators(api, {
    enabled: open && space.canInvite,
  });

  const resendInvitation = useResendInvitation(api);
  const revokeInvitation = useRevokeInvitation(api);
  const setMemberRole = useSetSpaceMemberRole(api);
  const approveRequest = useApproveAccessRequest(api);
  const declineRequest = useDeclineAccessRequest(api);

  const members = membersQuery.data ?? [];
  const invitations = invitationsQuery.data ?? [];
  const accessRequests = accessRequestsQuery.data ?? [];
  const collaborators = collaboratorsQuery.data ?? [];
  const isOwner = space.role === "owner";

  const shareDraft = useSpaceShareDraft({
    api,
    spaceId: space.id,
    members,
    collaborators,
  });

  function handleOpenChange(next: boolean) {
    if (!next) {
      shareDraft.reset();
      setExpanded(false);
      setDemotingAccountId(undefined);
      setResetDialogOpen(false);
    }
    setOpen(next);
  }

  function handleChangeMemberRole(member: SpaceMember, nextRole: AssignableSpaceRole) {
    if (nextRole === "guest") {
      setDemotingAccountId(member.accountId);
      return;
    }
    setMemberRole.mutate({ id: space.id, accountId: member.accountId, role: nextRole });
  }

  function handleResend(pending: PendingShareInvite) {
    const invitation = pending.invitation;
    if (!invitation) return;
    resendInvitation.mutate(
      { id: space.id, invitationId: invitation.id },
      {
        onSuccess: () => toast.success(`Resent invitation to ${invitation.email}`),
        onError: (error) => {
          if (spaceErrorCode(error) === SPACE_ERROR_CODES.invitationRateLimited) {
            toast.error("You've reached the daily invitation limit (50 per day).");
            return;
          }
          toast.error(`Could not resend invitation to ${invitation.email}.`, {
            action: { label: "Retry", onClick: () => handleResend(pending) },
          });
        },
      },
    );
  }

  function handleRevoke(pending: PendingShareInvite) {
    const invitation = pending.invitation;
    if (!invitation) return;
    revokeInvitation.mutate(
      { id: space.id, invitationId: invitation.id },
      {
        onSuccess: (revoked) => {
          toast(`Revoked invitation for ${revoked.email}`, {
            action: {
              label: "Undo",
              onClick: () => {
                shareDraft.reinvite.mutate(
                  { id: space.id, emails: [revoked.email], role: revoked.role },
                  {
                    onSuccess: () => toast.success(`Restored invitation for ${revoked.email}`),
                    onError: () =>
                      toast.error(`Could not restore invitation for ${revoked.email}.`),
                  },
                );
              },
            },
          });
        },
        onError: () => toast.error(`Could not revoke invitation for ${invitation.email}.`),
      },
    );
  }

  const now = Math.max(
    membersQuery.dataUpdatedAt,
    invitationsQuery.dataUpdatedAt,
    accessRequestsQuery.dataUpdatedAt,
  );
  const rows = buildSharePeopleRows({
    members,
    invitations: space.canInvite ? invitations : [],
    optimistic: shareDraft.optimisticInvites,
    failed: shareDraft.failedInvites,
    freshEmails: shareDraft.freshEmails,
    now,
  });

  const requestBusyId = approveRequest.isPending
    ? approveRequest.variables.requestId
    : declineRequest.isPending
      ? declineRequest.variables.requestId
      : undefined;

  function handleApproveRequest(request: SpaceAccessRequest, role: SpaceInviteRole) {
    approveRequest.mutate(
      { id: space.id, requestId: request.id, role },
      {
        onSuccess: () => toast.success(`Added ${request.requesterName} to ${space.name}`),
        onError: (error) => {
          const code = spaceErrorCode(error);
          if (code === SPACE_ERROR_CODES.accessRequestAlreadyDecided) {
            void accessRequestsQuery.refetch();
            toast("This request was already handled.");
            return;
          }
          if (code === SPACE_ERROR_CODES.joinLimitReached) {
            toast.error(`${request.requesterName} needs to upgrade to join as a Member.`);
            return;
          }
          toast.error(`Could not approve ${request.requesterName}’s request.`);
        },
      },
    );
  }

  function handleDeclineRequest(request: SpaceAccessRequest) {
    declineRequest.mutate(
      { id: space.id, requestId: request.id },
      {
        onSuccess: () => toast(`Declined ${request.requesterName}’s request`),
        onError: (error) => {
          if (spaceErrorCode(error) === SPACE_ERROR_CODES.accessRequestAlreadyDecided) {
            void accessRequestsQuery.refetch();
            toast("This request was already handled.");
            return;
          }
          toast.error(`Could not decline ${request.requesterName}’s request.`);
        },
      },
    );
  }

  const pendingBusyId = resendInvitation.isPending
    ? resendInvitation.variables.invitationId
    : revokeInvitation.isPending
      ? revokeInvitation.variables.invitationId
      : undefined;
  const roleFailure = setMemberRole.isError
    ? spaceFailureMessage(setMemberRole.error, "role")
    : undefined;

  return (
    <>
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverAnchor asChild>
          <div ref={anchorRef} className="ml-auto flex flex-none items-center gap-1.5">
            <SpaceShareTopBarControls
              members={members}
              memberCount={space.memberCount}
              canInvite={space.canInvite}
              open={open}
              onOpen={() => handleOpenChange(!open)}
            />
          </div>
        </PopoverAnchor>
        <PopoverContent
          align="end"
          sideOffset={6}
          onPointerDownOutside={(event) => {
            if (
              demotingAccountId !== undefined ||
              resetDialogOpen ||
              (event.target instanceof Node && anchorRef.current?.contains(event.target))
            ) {
              event.preventDefault();
            }
          }}
          onFocusOutside={(event) => {
            if (demotingAccountId !== undefined || resetDialogOpen) event.preventDefault();
          }}
          className="w-auto border-0 bg-transparent p-0 shadow-none ring-0"
        >
          <SpaceShareCard
            spaceName={space.name}
            isOwner={isOwner}
            canInvite={space.canInvite}
            inviteRow={shareDraft.inviteRow}
            requests={space.canInvite ? accessRequests : []}
            requestRoles={requestRoles}
            {...(requestBusyId !== undefined && { requestBusyId })}
            now={now}
            rows={rows}
            expanded={expanded}
            rolePending={setMemberRole.isPending}
            {...(pendingBusyId !== undefined && { pendingBusyId })}
            {...(roleFailure !== undefined && { roleFailure })}
            {...(isOwner && {
              inviteLinkFooter: (
                <SpaceInviteLinkControl
                  api={api}
                  spaceId={space.id}
                  variant="popover"
                  enabled={open}
                  onDialogOpenChange={setResetDialogOpen}
                />
              ),
            })}
            renderMemberRoleWrapper={(member, trigger) => (
              <DemoteGuestPopover
                api={api}
                spaceId={space.id}
                member={member}
                open={demotingAccountId === member.accountId}
                onOpenChange={(next) => {
                  if (!next) setDemotingAccountId(undefined);
                }}
              >
                <span className="inline-flex flex-none">{trigger}</span>
              </DemoteGuestPopover>
            )}
            onExpandAll={() => setExpanded(true)}
            onChangeRequestRole={(requestId, role) =>
              setRequestRoles((current) => ({ ...current, [requestId]: role }))
            }
            onApproveRequest={handleApproveRequest}
            onDeclineRequest={handleDeclineRequest}
            onChangeMemberRole={handleChangeMemberRole}
            onRemoveMember={(member) => {
              handleOpenChange(false);
              setRemoving(member);
            }}
            onResendInvitation={handleResend}
            onRevokeInvitation={handleRevoke}
            onRetryInvitation={(pending) => shareDraft.sendEmails([pending.email], pending.role)}
            onManageMembers={() => {
              handleOpenChange(false);
              onManageMembers();
            }}
          />
        </PopoverContent>
      </Popover>

      {removing && (
        <RemoveMemberDialog
          api={api}
          space={space}
          member={removing}
          members={members}
          open
          onOpenChange={(next) => {
            if (!next) setRemoving(undefined);
          }}
        />
      )}
    </>
  );
}
