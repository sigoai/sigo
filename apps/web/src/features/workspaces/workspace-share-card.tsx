import type {
  AssignableWorkspaceRole,
  WorkspaceAccessRequest,
  WorkspaceInviteRole,
  WorkspaceMember,
} from "@sigo/workspaces/contract";
import { Settings, UserPlus } from "lucide-react";
import { useId, type ReactElement, type ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import {
  WorkspaceShareInviteRow,
  type WorkspaceShareInviteRowProps,
} from "./workspace-share-invite-row.tsx";
import { ShareAccessRequestRow, ShareMemberRow, SharePendingRow } from "./workspace-share-rows.tsx";
import {
  buildAvatarStack,
  SHARE_PEOPLE_COLLAPSE_LIMIT,
  type PendingShareInvite,
  type SharePersonRow,
} from "./workspace-share.ts";

// Pure presentational components for the Workspace topbar share controls and Share popover card
// (board DeskWorkspaceShare, decision 0105, SIGO-587). Zero network or query dependencies so Gallery renders every state
// directly from fixtures.

export function WorkspaceShareTopBarControls({
  members,
  memberCount,
  canInvite,
  open,
  onOpen,
}: {
  readonly members: readonly WorkspaceMember[];
  readonly memberCount: number;
  readonly canInvite: boolean;
  readonly open: boolean;
  readonly onOpen: () => void;
}) {
  const stack = buildAvatarStack(members);
  const totalCount = stack.total > 0 ? stack.total : memberCount;

  return (
    <>
      {stack.visible.length > 0 && (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={onOpen}
          className={cn(
            "inline-flex h-7.5 cursor-pointer items-center rounded-capsule border-0 pr-1.5 pl-1 outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
            open ? "bg-fill-selected" : "bg-transparent hover:bg-fill-regular",
            // `Invite` opens the same card, so the people give way in a narrow bar.
            canInvite && "@max-[46rem]/workspace-bar:hidden",
          )}
        >
          <span className="sr-only">People with access: {totalCount}</span>
          {stack.visible.map((member) => (
            <span
              key={member.accountId}
              aria-hidden="true"
              className="grid size-5.5 flex-none place-items-center rounded-capsule bg-fill-strong text-caption font-semibold text-fg ring-2 ring-surface-ground not-first:-ml-1.5"
            >
              {member.name.slice(0, 1).toLocaleUpperCase() || "?"}
            </span>
          ))}
          {stack.overflow > 0 && (
            <span
              aria-hidden="true"
              className="-ml-1.5 grid size-5.5 flex-none place-items-center rounded-capsule bg-fill-regular text-caption font-semibold text-fg-muted ring-2 ring-surface-ground"
            >
              +{stack.overflow}
            </span>
          )}
        </button>
      )}
      {canInvite && (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={onOpen}
          className={cn(
            "inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-capsule border-0 pr-3 pl-2.5 text-body font-medium text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
            open ? "bg-fill-selected" : "bg-fill-regular hover:bg-fill-strong",
          )}
        >
          <UserPlus aria-hidden="true" className="size-3.5" strokeWidth={1.6} />
          Invite
        </button>
      )}
    </>
  );
}

export interface WorkspaceShareCardProps {
  readonly workspaceName: string;
  readonly isOwner: boolean;
  readonly canInvite: boolean;
  readonly inviteRow?: Omit<WorkspaceShareInviteRowProps, "workspaceName">;
  readonly requests?: readonly WorkspaceAccessRequest[];
  readonly requestRoles?: Readonly<Record<string, WorkspaceInviteRole>>;
  readonly requestBusyId?: string;
  readonly now?: number;
  readonly rows: readonly SharePersonRow[];
  readonly expanded: boolean;
  readonly rolePending?: boolean;
  readonly pendingBusyId?: string;
  readonly roleFailure?: string;
  readonly inviteLinkFooter?: ReactNode;
  readonly renderMemberRoleWrapper?: (member: WorkspaceMember, trigger: ReactElement) => ReactNode;
  readonly onExpandAll: () => void;
  readonly onChangeRequestRole?: (requestId: string, role: WorkspaceInviteRole) => void;
  readonly onApproveRequest?: (request: WorkspaceAccessRequest, role: WorkspaceInviteRole) => void;
  readonly onDeclineRequest?: (request: WorkspaceAccessRequest) => void;
  readonly onChangeMemberRole?: (member: WorkspaceMember, role: AssignableWorkspaceRole) => void;
  readonly onRemoveMember?: (member: WorkspaceMember) => void;
  readonly onResendInvitation?: (pending: PendingShareInvite) => void;
  readonly onRevokeInvitation?: (pending: PendingShareInvite) => void;
  readonly onRetryInvitation?: (pending: PendingShareInvite) => void;
  readonly onManageMembers: () => void;
}

export function WorkspaceShareCard({
  workspaceName,
  isOwner,
  canInvite,
  inviteRow,
  requests,
  requestRoles,
  requestBusyId,
  now = 0,
  rows,
  expanded,
  rolePending = false,
  pendingBusyId,
  roleFailure,
  inviteLinkFooter,
  renderMemberRoleWrapper,
  onExpandAll,
  onChangeRequestRole,
  onApproveRequest,
  onDeclineRequest,
  onChangeMemberRole,
  onRemoveMember,
  onResendInvitation,
  onRevokeInvitation,
  onRetryInvitation,
  onManageMembers,
}: WorkspaceShareCardProps) {
  const titleId = useId();
  const requestsHeadingId = useId();
  const peopleHeadingId = useId();
  const pendingRequests = canInvite && requests && requests.length > 0 ? requests : [];
  const shouldCollapse = !expanded && rows.length > SHARE_PEOPLE_COLLAPSE_LIMIT;
  const visibleRows = shouldCollapse ? rows.slice(0, SHARE_PEOPLE_COLLAPSE_LIMIT) : rows;

  return (
    <section
      data-slot="workspace-share-card"
      aria-labelledby={titleId}
      className="flex w-110 max-w-[calc(100vw-2rem)] flex-col rounded-card bg-surface-popover text-body text-fg-on-popover shadow-overlay ring-1 ring-line-overlay [--line:var(--line-overlay-divider)]"
    >
      <h2 id={titleId} className="m-0 px-4 pt-3.5 pb-2.5 text-body-lg font-semibold">
        Invite to {workspaceName}
      </h2>

      {canInvite && inviteRow && (
        <WorkspaceShareInviteRow workspaceName={workspaceName} {...inviteRow} />
      )}

      <div role="separator" className="h-px bg-line" />

      {pendingRequests.length > 0 && (
        <>
          <div role="group" aria-labelledby={requestsHeadingId} className="px-2 pt-2 pb-1">
            <h3
              id={requestsHeadingId}
              className="m-0 px-2 pt-0.5 pb-1 text-label font-semibold text-fg-subtle"
            >
              Requests · {pendingRequests.length}
            </h3>
            {pendingRequests.map((request) => (
              <ShareAccessRequestRow
                key={request.id}
                request={request}
                role={requestRoles?.[request.id] ?? "member"}
                busy={requestBusyId === request.id}
                now={now}
                onChangeRole={(role) => onChangeRequestRole?.(request.id, role)}
                onApprove={(role) => onApproveRequest?.(request, role)}
                onDecline={() => onDeclineRequest?.(request)}
              />
            ))}
          </div>
          <div role="separator" className="mx-4 h-px bg-line" />
        </>
      )}

      <div role="group" aria-labelledby={peopleHeadingId} className="px-2 pt-2 pb-1">
        <h3
          id={peopleHeadingId}
          className="m-0 px-2 pt-0.5 pb-1 text-label font-semibold text-fg-subtle"
        >
          People with access
        </h3>

        {roleFailure && (
          <p role="alert" className="m-0 px-2 pb-1 text-label text-danger">
            {roleFailure}
          </p>
        )}

        <div
          className={cn(
            expanded && rows.length > SHARE_PEOPLE_COLLAPSE_LIMIT && "max-h-72 overflow-y-auto",
          )}
        >
          {visibleRows.map((row) =>
            row.kind === "member" ? (
              <ShareMemberRow
                key={row.key}
                member={row.member}
                isOwner={isOwner}
                rolePending={rolePending}
                renderRoleWrapper={renderMemberRoleWrapper}
                onChangeRole={onChangeMemberRole}
                onRemove={onRemoveMember}
              />
            ) : (
              <SharePendingRow
                key={row.key}
                pending={row.pending}
                busy={pendingBusyId === row.pending.id}
                onResend={onResendInvitation}
                onRevoke={onRevokeInvitation}
                onRetry={onRetryInvitation}
              />
            ),
          )}
        </div>

        {shouldCollapse && (
          <button
            type="button"
            onClick={onExpandAll}
            className="mt-0.5 h-7 cursor-pointer rounded-inner border-0 bg-transparent px-2 text-label text-fg-muted hover:bg-fill-regular"
          >
            Show all {rows.length}
          </button>
        )}
      </div>

      {isOwner && inviteLinkFooter && (
        <>
          <div role="separator" className="h-px bg-line" />
          {inviteLinkFooter}
        </>
      )}

      <div role="separator" className="h-px bg-line" />
      <div className="flex h-10 items-center px-4">
        <button
          type="button"
          onClick={onManageMembers}
          className="inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-label text-fg-muted hover:text-fg"
        >
          <Settings aria-hidden="true" className="size-3" strokeWidth={1.6} />
          {isOwner ? "Manage members" : "View members"}
        </button>
      </div>
    </section>
  );
}
