import type {
  AssignableWorkspaceRole,
  WorkspaceAccessRequest,
  WorkspaceInviteRole,
  WorkspaceMember,
} from "@sigo/workspaces/contract";
import { ChevronDown, Ellipsis } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  cn,
} from "../../ui/index.ts";
import { compactTimeAgo } from "./workspace-invitations.ts";
import { ROLE_LABEL } from "./workspace-members.ts";
import type { PendingShareInvite } from "./workspace-share.ts";

export function ShareAccessRequestRow({
  request,
  role,
  busy,
  now,
  onChangeRole,
  onApprove,
  onDecline,
}: {
  readonly request: WorkspaceAccessRequest;
  readonly role: WorkspaceInviteRole;
  readonly busy: boolean;
  readonly now: number;
  readonly onChangeRole: (role: WorkspaceInviteRole) => void;
  readonly onApprove: (role: WorkspaceInviteRole) => void;
  readonly onDecline: () => void;
}) {
  const roleLabel = ROLE_LABEL[role];
  const time = compactTimeAgo(request.createdAt, now);
  const sub = request.message
    ? `${request.requesterEmail} · “${request.message}”`
    : request.requesterEmail;

  return (
    <div
      aria-label={`${request.requesterName} asked to join`}
      className="flex min-h-11 items-center gap-2.5 rounded-inner px-2"
    >
      <span
        aria-hidden="true"
        className="grid size-6 flex-none place-items-center rounded-capsule bg-fill-strong text-caption font-semibold text-fg"
      >
        {request.requesterName.slice(0, 1).toLocaleUpperCase() || "?"}
      </span>
      <span className="flex min-w-0 flex-1 flex-col leading-4">
        <span className="truncate whitespace-nowrap">
          <span className="font-medium">{request.requesterName}</span>{" "}
          <span className="text-label text-fg-subtle">· {time}</span>
        </span>
        {sub && <span className="truncate text-label text-fg-subtle">{sub}</span>}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={busy}
            aria-label={`Role for ${request.requesterName}: ${roleLabel}`}
            className="inline-flex h-6.5 flex-none cursor-pointer items-center gap-1 rounded-inner border-0 bg-transparent pr-1.5 pl-2 text-label text-fg-muted outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-60"
          >
            <span>{roleLabel}</span>
            <ChevronDown aria-hidden="true" className="size-2.5 flex-none" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          aria-label={`Role for ${request.requesterName}`}
          className="w-36"
        >
          <DropdownMenuRadioGroup
            value={role}
            onValueChange={(next) => {
              if (next === "member" || next === "guest") onChangeRole(next);
            }}
          >
            <DropdownMenuRadioItem value="member">Member</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="guest">Guest</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        type="button"
        disabled={busy}
        onClick={onDecline}
        className="inline-flex h-7 flex-none cursor-pointer items-center rounded-capsule border-0 bg-fill-regular px-2.5 text-label font-medium text-fg-on-popover outline-none hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-60"
      >
        Decline
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => onApprove(role)}
        className="inline-flex h-7 flex-none cursor-pointer items-center rounded-capsule border-0 bg-accent px-3 text-label font-semibold text-fg-on-accent outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-60"
      >
        Approve
      </button>
    </div>
  );
}

export function ShareMemberRow({
  member,
  isOwner,
  rolePending,
  renderRoleWrapper,
  onChangeRole,
  onRemove,
}: {
  readonly member: WorkspaceMember;
  readonly isOwner: boolean;
  readonly rolePending: boolean;
  readonly renderRoleWrapper?:
    | ((member: WorkspaceMember, trigger: ReactElement) => ReactNode)
    | undefined;
  readonly onChangeRole?:
    | ((member: WorkspaceMember, role: AssignableWorkspaceRole) => void)
    | undefined;
  readonly onRemove?: ((member: WorkspaceMember) => void) | undefined;
}) {
  const roleLabel = ROLE_LABEL[member.role];
  const editable = isOwner && member.role !== "owner";
  const memberQuotaBlocked = member.role === "guest" && member.needsUpgradeForMember === true;
  const sub = isOwner ? member.email : undefined;

  const roleControl = editable ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={rolePending}
          aria-label={`Role for ${member.name}: ${roleLabel}`}
          className="inline-flex h-6.5 flex-none cursor-pointer items-center gap-1 rounded-inner border-0 bg-transparent pr-1.5 pl-2 text-label text-fg-muted outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-60"
        >
          <span>{roleLabel}</span>
          <ChevronDown aria-hidden="true" className="size-2.5 flex-none" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        aria-label={`Role for ${member.name}`}
        className={memberQuotaBlocked ? "w-64" : "w-44"}
      >
        <DropdownMenuRadioGroup
          value={member.role}
          onValueChange={(next) => {
            if (next === member.role) return;
            if (next === "member" && memberQuotaBlocked) return;
            if (next === "member" || next === "guest") onChangeRole?.(member, next);
          }}
        >
          <DropdownMenuRadioItem
            value="member"
            disabled={memberQuotaBlocked}
            className={memberQuotaBlocked ? "h-auto items-start py-1.5" : undefined}
          >
            <span className="flex flex-col gap-0.5">
              <span>Member</span>
              {memberQuotaBlocked && (
                <span className="text-caption font-normal text-fg-subtle">
                  {member.name} needs to upgrade to become a Member
                </span>
              )}
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="guest">Guest</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-danger focus:text-danger"
          onSelect={() => onRemove?.(member)}
        >
          Remove…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    <span className="flex-none px-2 text-label text-fg-subtle">{roleLabel}</span>
  );

  return (
    <div
      aria-label={`${member.name}${member.you ? " (you)" : ""}, ${roleLabel}`}
      className="flex h-11 items-center gap-2.5 rounded-inner px-2"
    >
      <span
        aria-hidden="true"
        className="grid size-6 flex-none place-items-center rounded-capsule bg-fill-strong text-caption font-semibold text-fg"
      >
        {member.name.slice(0, 1).toLocaleUpperCase() || "?"}
      </span>
      <span className="flex min-w-0 flex-1 flex-col leading-4">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-medium">{member.name}</span>
          {member.you && (
            <span className="flex-none rounded-capsule bg-fill-chip px-1.5 text-caption leading-4 text-fg-muted">
              You
            </span>
          )}
        </span>
        {sub && <span className="truncate text-label text-fg-subtle">{sub}</span>}
      </span>
      {editable && renderRoleWrapper ? renderRoleWrapper(member, roleControl) : roleControl}
    </div>
  );
}

export function SharePendingRow({
  pending,
  busy,
  onResend,
  onRevoke,
  onRetry,
}: {
  readonly pending: PendingShareInvite;
  readonly busy: boolean;
  readonly onResend?: ((pending: PendingShareInvite) => void) | undefined;
  readonly onRevoke?: ((pending: PendingShareInvite) => void) | undefined;
  readonly onRetry?: ((pending: PendingShareInvite) => void) | undefined;
}) {
  const roleLabel = ROLE_LABEL[pending.role];
  const canManage = Boolean(pending.invitation?.canRevoke);

  return (
    <div
      aria-label={`${pending.email}, ${roleLabel}, invited`}
      className={cn(
        "flex h-11 items-center gap-2.5 rounded-inner px-2",
        pending.fresh && !pending.failed && "bg-fill-faint",
      )}
    >
      <span
        aria-hidden="true"
        className="size-6 flex-none rounded-capsule border border-dashed border-line-control"
      />
      <span className="flex min-w-0 flex-1 flex-col leading-4">
        <span className="min-w-0 truncate font-medium text-fg-muted">{pending.email}</span>
        <span
          className={cn("truncate text-label", pending.failed ? "text-danger" : "text-fg-subtle")}
        >
          {pending.sub}
        </span>
      </span>

      {pending.failed ? (
        <Button
          type="button"
          size="small"
          variant="secondary"
          disabled={busy}
          onClick={() => onRetry?.(pending)}
          className="h-6.5 flex-none rounded-capsule px-2.5 text-label font-medium"
        >
          Retry
        </Button>
      ) : (
        <>
          <span className="flex-none px-2 text-label text-fg-subtle">{roleLabel}</span>
          {canManage && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Invitation options for ${pending.email}`}
                  className="grid size-6 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-subtle outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-60"
                >
                  <Ellipsis aria-hidden="true" className="size-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                aria-label={`Invitation options for ${pending.email}`}
              >
                <DropdownMenuItem onSelect={() => onResend?.(pending)}>Resend</DropdownMenuItem>
                <DropdownMenuItem
                  className="text-danger focus:text-danger"
                  onSelect={() => onRevoke?.(pending)}
                >
                  Revoke
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </>
      )}
    </div>
  );
}
