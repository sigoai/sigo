import {
  WORKSPACE_ERROR_CODES,
  type AssignableWorkspaceRole,
  type Workspace,
  type WorkspaceAccessRequest,
  type WorkspaceInviteRole,
  type WorkspaceMember,
} from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  useApproveAccessRequest,
  useDeclineAccessRequest,
  useResendInvitation,
  useRevokeInvitation,
  useSetWorkspaceMemberRole,
  useWorkspaceAccessRequests,
  useWorkspaceCollaborators,
  useWorkspaceInvitations,
  useWorkspaceMembers,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useRef, useState } from "react";

import { Popover, PopoverAnchor, PopoverContent, toast } from "../../ui/index.ts";
import { useWorkspaceShareDraft } from "./use-workspace-share-draft.ts";
import { workspaceFailureMessage } from "./workspace-copy.ts";
import { WorkspaceInviteLinkControl } from "./workspace-invite-link.tsx";
import { DemoteGuestPopover, RemoveMemberDialog } from "./workspace-member-dialogs.tsx";
import { WorkspaceShareCard, WorkspaceShareTopBarControls } from "./workspace-share-card.tsx";
import { buildSharePeopleRows, type PendingShareInvite } from "./workspace-share.ts";

// Stateful Workspace topbar Share popover (board DeskWorkspaceShare, decision 0105, SIGO-587).
// Hosts the topbar avatar stack + Invite button, invite draft hook, Owner role changes & removal,
// pending invitation Resend/Revoke with Undo, and Manage members navigation.

export function WorkspaceSharePopover({
  api,
  workspace,
  onManageMembers,
}: {
  readonly api: WorkspacesApi;
  readonly workspace: Workspace;
  readonly onManageMembers: () => void;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [removing, setRemoving] = useState<WorkspaceMember | undefined>(undefined);
  const [demotingAccountId, setDemotingAccountId] = useState<string | undefined>(undefined);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [requestRoles, setRequestRoles] = useState<Record<string, WorkspaceInviteRole>>({});

  const membersQuery = useWorkspaceMembers(api, workspace.id);
  const invitationsQuery = useWorkspaceInvitations(api, workspace.id, {
    enabled: open && workspace.canInvite,
  });
  const accessRequestsQuery = useWorkspaceAccessRequests(api, workspace.id, {
    enabled: open && workspace.canInvite,
  });
  const collaboratorsQuery = useWorkspaceCollaborators(api, {
    enabled: open && workspace.canInvite,
  });

  const resendInvitation = useResendInvitation(api);
  const revokeInvitation = useRevokeInvitation(api);
  const setMemberRole = useSetWorkspaceMemberRole(api);
  const approveRequest = useApproveAccessRequest(api);
  const declineRequest = useDeclineAccessRequest(api);

  const members = membersQuery.data ?? [];
  const invitations = invitationsQuery.data ?? [];
  const accessRequests = accessRequestsQuery.data ?? [];
  const collaborators = collaboratorsQuery.data ?? [];
  const isOwner = workspace.role === "owner";

  const shareDraft = useWorkspaceShareDraft({
    api,
    workspaceId: workspace.id,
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

  function handleChangeMemberRole(member: WorkspaceMember, nextRole: AssignableWorkspaceRole) {
    if (nextRole === "guest") {
      setDemotingAccountId(member.accountId);
      return;
    }
    setMemberRole.mutate({ id: workspace.id, accountId: member.accountId, role: nextRole });
  }

  function handleResend(pending: PendingShareInvite) {
    const invitation = pending.invitation;
    if (!invitation) return;
    resendInvitation.mutate(
      { id: workspace.id, invitationId: invitation.id },
      {
        onSuccess: () => toast.success(`Resent invitation to ${invitation.email}`),
        onError: (error) => {
          if (workspaceErrorCode(error) === WORKSPACE_ERROR_CODES.invitationRateLimited) {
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
      { id: workspace.id, invitationId: invitation.id },
      {
        onSuccess: (revoked) => {
          toast(`Revoked invitation for ${revoked.email}`, {
            action: {
              label: "Undo",
              onClick: () => {
                shareDraft.reinvite.mutate(
                  { id: workspace.id, emails: [revoked.email], role: revoked.role },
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
    invitations: workspace.canInvite ? invitations : [],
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

  function handleApproveRequest(request: WorkspaceAccessRequest, role: WorkspaceInviteRole) {
    approveRequest.mutate(
      { id: workspace.id, requestId: request.id, role },
      {
        onSuccess: () => toast.success(`Added ${request.requesterName} to ${workspace.name}`),
        onError: (error) => {
          const code = workspaceErrorCode(error);
          if (code === WORKSPACE_ERROR_CODES.accessRequestAlreadyDecided) {
            void accessRequestsQuery.refetch();
            toast("This request was already handled.");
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
    declineRequest.mutate(
      { id: workspace.id, requestId: request.id },
      {
        onSuccess: () => toast(`Declined ${request.requesterName}’s request`),
        onError: (error) => {
          if (workspaceErrorCode(error) === WORKSPACE_ERROR_CODES.accessRequestAlreadyDecided) {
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
    ? workspaceFailureMessage(setMemberRole.error, "role")
    : undefined;

  return (
    <>
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverAnchor asChild>
          <div ref={anchorRef} className="ml-auto flex flex-none items-center gap-1.5">
            <WorkspaceShareTopBarControls
              members={members}
              memberCount={workspace.memberCount}
              canInvite={workspace.canInvite}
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
          <WorkspaceShareCard
            workspaceName={workspace.name}
            isOwner={isOwner}
            canInvite={workspace.canInvite}
            inviteRow={shareDraft.inviteRow}
            requests={workspace.canInvite ? accessRequests : []}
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
                <WorkspaceInviteLinkControl
                  api={api}
                  workspaceId={workspace.id}
                  variant="popover"
                  enabled={open}
                  onDialogOpenChange={setResetDialogOpen}
                />
              ),
            })}
            renderMemberRoleWrapper={(member, trigger) => (
              <DemoteGuestPopover
                api={api}
                workspaceId={workspace.id}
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
          workspace={workspace}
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
