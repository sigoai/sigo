import type { Space, SpaceMember } from "@sigo/spaces/contract";
import { type SpacesApi, useSpaceMembers } from "@sigo/spaces/headless";
import { Lock, Search } from "lucide-react";
import { useId, useState } from "react";

import { Button, SegmentedToggleGroup, SegmentedToggleGroupItem } from "../../ui/index.ts";
import {
  filterMembers,
  joinedLabel,
  type MemberFilter,
  memberCounts,
  orderMembers,
  ROLE_LABEL,
} from "./space-members.ts";

// Space settings > Members (board DeskBoardMembers, decision 0105): the read-only member list with the All / Members /
// Guests filter and a name search. Every member reads it; only the Owner sees emails. Transitional: role changes and
// removal (SIGO-584), the Pending filter and Invite people (SIGO-583), the Invitations group (SIGO-587, SIGO-588), and
// Membership history (SIGO-584) arrive with their tickets.

const FILTERS = [
  { value: "all", label: "All" },
  { value: "members", label: "Members" },
  { value: "guests", label: "Guests" },
] as const satisfies readonly { value: MemberFilter; label: string }[];

function isFilter(value: string): value is MemberFilter {
  return FILTERS.some((item) => item.value === value);
}

export function SpaceMembersSettings({ api, space }: { api: SpacesApi; space: Space }) {
  const members = useSpaceMembers(api, space.id);
  return (
    <>
      <p className="m-0 -mb-1 text-label text-fg-muted">
        Members create and edit. Guests view, comment, and review, but can’t edit.
      </p>
      {members.data ? (
        <MemberList
          members={members.data}
          owner={space.role === "owner"}
          now={members.dataUpdatedAt}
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
  members,
  owner,
  now,
}: {
  members: readonly SpaceMember[];
  owner: boolean;
  now: number;
}) {
  const [filter, setFilter] = useState<MemberFilter>("all");
  const [query, setQuery] = useState("");
  const searchId = useId();
  const counts = memberCounts(members);
  const rows = filterMembers(orderMembers(members), filter, query);
  const ownerName = members.find(({ role }) => role === "owner")?.name;
  const filterLabel = owner ? "Filter by name or email" : "Filter by name";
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
          value={filter}
          onValueChange={(next) => {
            if (isFilter(next)) setFilter(next);
          }}
        >
          {FILTERS.map((item) => (
            <SegmentedToggleGroupItem
              key={item.value}
              value={item.value}
              aria-label={`${item.label}, ${counts[item.value]}`}
              className="px-2.5"
            >
              {item.label}
              <span className="ml-1.5 font-medium text-fg-subtle">{counts[item.value]}</span>
            </SegmentedToggleGroupItem>
          ))}
        </SegmentedToggleGroup>
      </div>
      {rows.length > 0 ? (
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
