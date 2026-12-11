import {
  SPACE_ERROR_CODES,
  type Space,
  type SpaceAccessRequest,
  type SpaceInvitation,
  type SpaceMember,
} from "@sigo/spaces/contract";
import {
  spaceErrorCode,
  spacesQueryKeys,
  useSetSpaceMemberRole,
  useSpaceAccessRequests,
  useSpaceInvitations,
  useSpaceMembers,
  useUpdateSpace,
  type SpacesApi,
} from "@sigo/spaces/headless";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Ellipsis, Lock, Plus, Search } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  SegmentedToggleGroup,
  SegmentedToggleGroupItem,
  Switch,
} from "../../ui/index.ts";
import { spaceFailureMessage } from "./space-copy.ts";
import { SpaceInviteDialog } from "./space-invite-dialog.tsx";
import { SpaceInviteLinkControl } from "./space-invite-link.tsx";
import { DemoteGuestPopover, RemoveMemberDialog } from "./space-member-dialogs.tsx";
import { MembershipHistory } from "./space-member-history.tsx";
import {
  filterMembers,
  joinedLabel,
  type MemberFilter,
  memberCounts,
  orderMembers,
  ROLE_LABEL,
} from "./space-members.ts";
import { SpacePendingInvitations } from "./space-pending-invitations.tsx";
import { TransferOwnershipDialog } from "./space-transfer-dialog.tsx";

// Space settings > Members (board DeskWorkspaceMembers, decision 0105): member list with All / Members / Guests / Pending
// filter and name/email search, Invite people dialog and Pending invitations management, Owner role changes (with
// Member -> Guest confirmation), ownership transfer (`Make Owner…`), row removal (with Remove confirmation and Task
// reassignment), Owner-only Invitations settings (`Members can invite` and `Invite link`), and Owner-only Membership
// history.

type MembersTab = MemberFilter | "pending";

const BASE_FILTERS = [
  { value: "all", label: "All" },
  { value: "members", label: "Members" },
  { value: "guests", label: "Guests" },
] as const satisfies readonly { value: MemberFilter; label: string }[];

function isMembersTab(value: string, allowPending: boolean): value is MembersTab {
  return BASE_FILTERS.some((item) => item.value === value) || (allowPending && value === "pending");
}

export function SpaceMembersSettings({ api, space }: { api: SpacesApi; space: Space }) {
  const queryClient = useQueryClient();
  const members = useSpaceMembers(api, space.id);
  const invitations = useSpaceInvitations(api, space.id, { enabled: space.canInvite });
  const accessRequests = useSpaceAccessRequests(api, space.id, { enabled: space.canInvite });
  const owner = space.role === "owner";
  const accessLost =
    members.isError && spaceErrorCode(members.error) === SPACE_ERROR_CODES.notFound;

  useEffect(() => {
    if (!accessLost) return;
    // Propagate membership loss to the Spaces view's detail query so it transitions to DeskWorkspaceNoAccess.
    void queryClient.invalidateQueries({ queryKey: spacesQueryKeys.detail(api.origin, space.id) });
  }, [accessLost, api.origin, queryClient, space.id]);

  if (accessLost) return null;
  return (
    <>
      <p className="m-0 -mb-1 text-label text-fg-muted">
        Members create and edit. Guests view, comment, and review, but can’t edit.
      </p>
      {members.data ? (
        <MemberList
          api={api}
          space={space}
          members={members.data}
          invitations={invitations.data ?? []}
          accessRequests={accessRequests.data ?? []}
          owner={owner}
          now={Math.max(
            members.dataUpdatedAt,
            invitations.dataUpdatedAt,
            accessRequests.dataUpdatedAt,
          )}
        />
      ) : members.isError ? (
        <div role="alert" className="flex items-center gap-3 text-label text-fg-muted">
          Could not load the members of {space.name}.
          <Button
            type="button"
            size="small"
            variant="secondary"
            className="h-7 rounded-capsule px-3 font-medium"
            onClick={() => void members.refetch()}
          >
            Try again
          </Button>
        </div>
      ) : (
        <p role="status" className="m-0 text-label text-fg-subtle">
          Loading members…
        </p>
      )}
      {owner && <InvitationsSettings api={api} space={space} />}
      {owner && <MembershipHistory api={api} spaceId={space.id} />}
    </>
  );
}

function InvitationsSettings({ api, space }: { api: SpacesApi; space: Space }) {
  const update = useUpdateSpace(api);
  const failure = update.isError ? spaceFailureMessage(update.error, "change") : undefined;

  return (
    <section aria-label="Invitations" className="flex flex-col gap-1.5">
      <h2 className="m-0 text-label font-semibold text-fg-subtle">Invitations</h2>
      <div className="border-t border-line-hair">
        <div className="flex min-h-14 items-center gap-3">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-body font-medium text-fg">Members can invite</span>
            <span className="text-label text-fg-subtle">
              Members can invite people and approve requests
            </span>
          </span>
          <Switch
            size="md"
            aria-label="Members can invite"
            checked={space.membersCanInvite}
            disabled={update.isPending}
            onCheckedChange={(checked) => {
              update.mutate({
                id: space.id,
                version: space.version,
                membersCanInvite: checked,
              });
            }}
          />
        </div>
        <SpaceInviteLinkControl api={api} spaceId={space.id} variant="settings" />
      </div>
      {failure && (
        <p role="alert" className="m-0 text-label text-danger">
          {failure}
        </p>
      )}
    </section>
  );
}

function MemberList({
  api,
  space,
  members,
  invitations,
  accessRequests,
  owner,
  now,
}: {
  api: SpacesApi;
  space: Space;
  members: readonly SpaceMember[];
  invitations: readonly SpaceInvitation[];
  accessRequests: readonly SpaceAccessRequest[];
  owner: boolean;
  now: number;
}) {
  const [filter, setFilter] = useState<MembersTab>("all");
  const [query, setQuery] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [removing, setRemoving] = useState<SpaceMember | undefined>(undefined);
  const [transferTarget, setTransferTarget] = useState<SpaceMember | undefined>(undefined);
  const searchId = useId();
  const activeFilter: MembersTab = filter === "pending" && !space.canInvite ? "all" : filter;
  const counts = memberCounts(members);
  const rows =
    activeFilter === "pending" ? [] : filterMembers(orderMembers(members), activeFilter, query);
  const ownerName = members.find(({ role }) => role === "owner")?.name;
  const filterLabel = owner ? "Filter by name or email" : "Filter by name";
  const filters: readonly { value: MembersTab; label: string; count: number }[] = [
    ...BASE_FILTERS.map((item) => ({
      value: item.value,
      label: item.label,
      count: counts[item.value],
    })),
    ...(space.canInvite
      ? [
          {
            value: "pending" as const,
            label: "Pending",
            count: invitations.length + accessRequests.length,
          },
        ]
      : []),
  ];
  const setRole = useSetSpaceMemberRole(api);
  const roleFailure = setRole.isError ? spaceFailureMessage(setRole.error, "role") : undefined;

  return (
    <section aria-label="People" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <label
          htmlFor={searchId}
          className="flex h-7 w-48 flex-none items-center gap-1.5 rounded-capsule bg-surface-card px-2.5 text-label text-fg-subtle ring-1 ring-line-well ring-inset focus-within:ring-accent"
        >
          <Search aria-hidden="true" className="size-3 flex-none" />
          <input
            id={searchId}
            type="search"
            aria-label={filterLabel}
            placeholder={filterLabel}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="min-w-0 flex-1 bg-transparent text-label text-fg outline-none placeholder:text-fg-subtle"
          />
        </label>
        <SegmentedToggleGroup
          type="single"
          segmentSize="sm"
          aria-label="Show"
          value={activeFilter}
          onValueChange={(next) => {
            if (isMembersTab(next, space.canInvite)) setFilter(next);
          }}
        >
          {filters.map((item) => (
            <SegmentedToggleGroupItem
              key={item.value}
              value={item.value}
              aria-label={`${item.label}, ${item.count}`}
              className="px-2.5"
            >
              {item.label}
              <span className="ml-1.5 font-medium text-fg-subtle">{item.count}</span>
            </SegmentedToggleGroupItem>
          ))}
        </SegmentedToggleGroup>
        {space.canInvite && (
          <Button
            type="button"
            variant="accent"
            size="small"
            aria-haspopup="dialog"
            leftIcon={<Plus className="size-3" strokeWidth={2} />}
            className="ml-auto h-7 rounded-capsule px-3 text-label font-semibold"
            onClick={() => setInviteOpen(true)}
          >
            Invite people
          </Button>
        )}
      </div>
      {roleFailure && (
        <p role="alert" className="m-0 text-label text-danger">
          {roleFailure}
        </p>
      )}
      {activeFilter === "pending" ? (
        <SpacePendingInvitations
          api={api}
          space={space}
          invitations={invitations}
          accessRequests={accessRequests}
          query={query}
          now={now}
        />
      ) : rows.length > 0 ? (
        <ul aria-label="Members" className="m-0 list-none border-t border-line-hair p-0">
          {rows.map((member) => (
            <MemberRow
              key={member.accountId}
              api={api}
              spaceId={space.id}
              member={member}
              owner={owner}
              now={now}
              rolePending={setRole.isPending}
              onPromoteToMember={() =>
                setRole.mutate({ id: space.id, accountId: member.accountId, role: "member" })
              }
              onMakeOwner={() => setTransferTarget(member)}
              onRemove={() => setRemoving(member)}
            />
          ))}
        </ul>
      ) : (
        <p role="status" className="m-0 border-t border-line-hair pt-3 text-label text-fg-subtle">
          No one matches this filter.
        </p>
      )}
      {!owner && ownerName && (
        <p className="m-0 flex items-center gap-1.5 text-label text-fg-muted">
          <Lock aria-hidden="true" className="size-3" />
          Only {ownerName}, the Owner, can change roles or remove people.
        </p>
      )}
      {space.canInvite && (
        <SpaceInviteDialog
          api={api}
          space={space}
          members={members}
          open={inviteOpen}
          onOpenChange={setInviteOpen}
        />
      )}
      {removing && (
        <RemoveMemberDialog
          api={api}
          space={space}
          member={removing}
          members={members}
          open
          onOpenChange={(open) => {
            if (!open) setRemoving(undefined);
          }}
        />
      )}
      {transferTarget && (
        <TransferOwnershipDialog
          api={api}
          space={space}
          members={members}
          initialTargetAccountId={transferTarget.accountId}
          open
          onOpenChange={(open) => {
            if (!open) setTransferTarget(undefined);
          }}
        />
      )}
    </section>
  );
}

function MemberRow({
  api,
  spaceId,
  member,
  owner,
  now,
  rolePending,
  onPromoteToMember,
  onMakeOwner,
  onRemove,
}: {
  api: SpacesApi;
  spaceId: string;
  member: SpaceMember;
  owner: boolean;
  now: number;
  rolePending: boolean;
  onPromoteToMember: () => void;
  onMakeOwner: () => void;
  onRemove: () => void;
}) {
  const [confirmDemote, setConfirmDemote] = useState(false);
  const openingDemote = useRef(false);
  const role = ROLE_LABEL[member.role];
  const joined = joinedLabel(member, now);
  // Guests never have Bots here; Members' Bot counts wait for Space Bots in the Cloud.
  const sub = member.email ?? (member.role === "guest" ? role : undefined);
  const editable = owner && member.role !== "owner";
  const memberQuotaBlocked = member.role === "guest" && member.needsUpgradeForMember === true;

  return (
    <li
      aria-label={`${member.name}, ${role}, ${joined.toLowerCase()}`}
      className="flex min-h-13 items-center gap-3 not-first:border-t not-first:border-line-hair"
    >
      <span
        aria-hidden="true"
        className="grid size-7 flex-none place-items-center rounded-capsule bg-fill-strong text-label font-semibold text-fg"
      >
        {member.name.slice(0, 1).toLocaleUpperCase()}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-body font-medium">{member.name}</span>
          {member.you && (
            <span className="inline-flex h-4 flex-none items-center rounded-capsule bg-fill-chip px-1.5 text-caption font-medium text-fg-muted">
              You
            </span>
          )}
        </span>
        {sub && <span className="truncate text-label text-fg-subtle">{sub}</span>}
      </span>

      {editable ? (
        <DemoteGuestPopover
          api={api}
          spaceId={spaceId}
          member={member}
          open={confirmDemote}
          onOpenChange={setConfirmDemote}
        >
          <span className="inline-flex flex-none">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  disabled={rolePending}
                  aria-label={`Role for ${member.name}: ${role}`}
                  className={cn(
                    "inline-flex h-7 w-23 flex-none cursor-pointer items-center justify-between rounded-capsule border-0 px-2.5 text-label font-medium text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-60",
                    confirmDemote ? "bg-fill-selected" : "bg-fill-strong",
                  )}
                >
                  <span>{role}</span>
                  <ChevronDown aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                aria-label={`Role for ${member.name}`}
                onCloseAutoFocus={(event) => {
                  // Keep focus inside the confirmation popover instead of returning it to the trigger.
                  if (openingDemote.current) {
                    openingDemote.current = false;
                    event.preventDefault();
                  }
                }}
              >
                <DropdownMenuRadioGroup
                  value={member.role}
                  onValueChange={(next) => {
                    if (next === member.role) return;
                    if (next === "guest") {
                      openingDemote.current = true;
                      setConfirmDemote(true);
                    } else if (next === "member" && !memberQuotaBlocked) {
                      onPromoteToMember();
                    }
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
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </DemoteGuestPopover>
      ) : (
        <span className="w-23 flex-none pl-2.5 text-label text-fg-muted">{role}</span>
      )}

      <span className="w-49 flex-none truncate text-label text-fg-subtle max-sm:hidden">
        {joined}
      </span>

      {owner &&
        (editable ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Actions for ${member.name}`}
                className="grid size-6.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-subtle outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected"
              >
                <Ellipsis aria-hidden="true" className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              aria-label={`Actions for ${member.name}`}
              className="w-50"
            >
              {member.role === "member" && (
                <>
                  <DropdownMenuItem onSelect={() => onMakeOwner()}>Make Owner…</DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem
                className="text-danger focus:text-danger"
                onSelect={() => onRemove()}
              >
                Remove from Space…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span aria-hidden="true" className="w-6.5 flex-none" />
        ))}
    </li>
  );
}
