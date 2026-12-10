import type { SpaceMember, SpaceMemberVia, SpaceRole } from "@sigo/spaces/contract";

// Members page logic (board DeskBoardMembers, decision 0105): row order, the All / Members / Guests filter with its
// counts, the name (and, for the Owner, email) search, and the role and joined copy each row shows.

export type MemberFilter = "all" | "members" | "guests";

export const ROLE_LABEL: Record<SpaceRole, string> = {
  owner: "Owner",
  member: "Member",
  guest: "Guest",
};

const VIA_LABEL: Record<SpaceMemberVia, string> = {
  created: "created the Space",
  invitation: "via invitation",
  link: "via invite link",
  request: "via request",
  transfer: "via ownership transfer",
};

function rank(member: SpaceMember): number {
  if (member.role === "owner") return 0;
  return member.you ? 1 : 2;
}

/** The Owner first, then you, then everyone by name. */
export function orderMembers(members: readonly SpaceMember[]): SpaceMember[] {
  return members.toSorted(
    (left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name),
  );
}

/** People per filter: Members counts everyone who edits (the Owner included), Guests the rest. */
export function memberCounts(members: readonly SpaceMember[]): Record<MemberFilter, number> {
  const guests = members.filter(({ role }) => role === "guest").length;
  return { all: members.length, members: members.length - guests, guests };
}

/** Rows matching the filter and the search; the search matches names, and emails where the viewer sees them. */
export function filterMembers(
  members: readonly SpaceMember[],
  filter: MemberFilter,
  query: string,
): SpaceMember[] {
  const needle = query.trim().toLocaleLowerCase();
  return members.filter((member) => {
    if (filter === "members" && member.role === "guest") return false;
    if (filter === "guests" && member.role !== "guest") return false;
    if (!needle) return true;
    return [member.name, member.email ?? ""].some((text) =>
      text.toLocaleLowerCase().includes(needle),
    );
  });
}

/** `Joined Oct 2 · created the Space`; the year shows only when it is not the current one. */
export function joinedLabel(member: SpaceMember, now: number): string {
  const joined = new Date(member.joinedAt);
  const sameYear = joined.getFullYear() === new Date(now).getFullYear();
  const date = joined.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(!sameYear && { year: "numeric" }),
  });
  return `Joined ${date} · ${VIA_LABEL[member.via]}`;
}
