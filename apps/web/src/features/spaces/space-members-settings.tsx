import type { Space, SpaceInvitation, SpaceMember } from "@sigo/spaces/contract";
import { type SpacesApi, useSpaceInvitations, useSpaceMembers } from "@sigo/spaces/headless";
import { Lock, Plus, Search } from "lucide-react";
import { useId, useState } from "react";

import { Button, SegmentedToggleGroup, SegmentedToggleGroupItem } from "../../ui/index.ts";
import { SpaceInviteDialog } from "./space-invite-dialog.tsx";
import {
  filterMembers,
  joinedLabel,
  type MemberFilter,
  memberCounts,
  orderMembers,
  ROLE_LABEL,
} from "./space-members.ts";
import { SpacePendingInvitations } from "./space-pending-invitations.tsx";

// Space settings > Members (board DeskBoardMembers, decision 0105): member list with All / Members / Guests / Pending
// filter, name/email search, Invite people dialog, and Pending invitations management (Resend / Revoke with Undo).

type MembersTab = MemberFilter | "pending";

const BASE_FILTERS = [
  { value: "all", label: "All" },
  { value: "members", label: "Members" },
  { value: "guests", label: "Guests" },
] as const satisfies readonly { value: MemberFilter; label: string }[];

function isMembersTab(value: string, allowPending: boolean): value is MembersTab {
  return (
    BASE_FILTERS.some((item) => item.value === value) || (allowPending && value === "pending")
  );
}

export function SpaceMembersSettings({ api, space }: { api: SpacesApi; space: Space }) {
  const members = useSpaceMembers(api, space.id);
  const invitations = useSpaceInvitations(api, space.id, { enabled: space.canInvite });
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
          owner={space.role === "owner"}
          now={Math.max(members.dataUpdatedAt, invitations.dataUpdatedAt, Date.now())}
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
    </>
  );
}

function MemberList({
  api,
  space,
  members,
  invitations,
  owner,
  now,
}: {
  api: SpacesApi;
  space: Space;
  members: readonly SpaceMember[];
  invitations: readonly SpaceInvitation[];
  owner: boolean;
  now: number;
}) {
  const [filter, setFilter] = useState<MembersTab>("all");
  const [query, setQuery] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const searchId = useId();
  const activeFilter: MembersTab = filter === "pending" && !space.canInvite ? "all" : filter;
  const counts = memberCounts(members);
  const rows =
    activeFilter === "pending" ? [] : filterMembers(orderMembers(members), activeFilter, query);
  const ownerName = members.find(({ role }) => role === "owner")?.name;
  const filterLabel = owner ? "Filter by name or email" : "Filter by name";
  const filters: readonly { value: MembersTab; label: string; count: number }[] = [
    ...BASE_FILTERS.map((item) => ({ ...item, count: counts[item.value] })),
    ...(space.canInvite ? [{ value: "pending" as const, label: "Pending", count: invitations.length }] : []),
  ];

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
      {activeFilter === "pending" ? (
        <SpacePendingInvitations
          api={api}
          space={space}
          invitations={invitations}
          query={query}
          now={now}
        />
      ) : rows.length > 0 ? (
        <ul aria-label="Members" className="m-0 list-none border-t border-line-hair p-0">
          {rows.map((member) => (
            <MemberRow key={member.accountId} member={member} now={now} />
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
    </section>
  );
}

function MemberRow({ member, now }: { member: SpaceMember; now: number }) {
  const role = ROLE_LABEL[member.role];
  const joined = joinedLabel(member, now);
  // Guests never have Bots here; Members' Bot counts wait for Space Bots in the Cloud.
  const sub = member.email ?? (member.role === "guest" ? role : undefined);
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
      <span className="w-23 flex-none pl-2.5 text-label text-fg-muted">{role}</span>
      <span className="w-49 flex-none truncate text-label text-fg-subtle max-sm:hidden">
        {joined}
      </span>
    </li>
  );
}
