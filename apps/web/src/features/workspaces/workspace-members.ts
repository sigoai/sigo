import {
  FORMER_MEMBER_LABEL,
  type WorkspaceMember,
  type WorkspaceMemberEvent,
  type WorkspaceMemberImpact,
  type WorkspaceMemberVia,
  type WorkspaceRole,
} from "@sigo/workspaces/contract";

// Members page logic (board DeskWorkspaceMembers, decision 0105): row order, the All / Members / Guests filter with its
// counts, the name (and, for the Owner, email) search, removal/leave consequences, role-change copy, and history copy.

export type MemberFilter = "all" | "members" | "guests";

export const ROLE_LABEL: Record<WorkspaceRole, string> = {
  owner: "Owner",
  member: "Member",
  guest: "Guest",
};

const VIA_LABEL: Record<WorkspaceMemberVia, string> = {
  created: "created the Workspace",
  invitation: "via invitation",
  link: "via invite link",
  request: "via request",
  transfer: "via ownership transfer",
  lark: "automatically with Lark",
};

function rank(member: WorkspaceMember): number {
  if (member.role === "owner") return 0;
  return member.you ? 1 : 2;
}

/** The Owner first, then you, then everyone by name. */
export function orderMembers(members: readonly WorkspaceMember[]): WorkspaceMember[] {
  return members.toSorted(
    (left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name),
  );
}

/** People per filter: Members counts everyone who edits (the Owner included), Guests the rest. */
export function memberCounts(members: readonly WorkspaceMember[]): Record<MemberFilter, number> {
  const guests = members.filter(({ role }) => role === "guest").length;
  return { all: members.length, members: members.length - guests, guests };
}

/** Rows matching the filter and the search; the search matches names, and emails where the viewer sees them. */
export function filterMembers(
  members: readonly WorkspaceMember[],
  filter: MemberFilter,
  query: string,
): WorkspaceMember[] {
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

/** Formats an epoch timestamp as `Dec 5` in the current year, or `Feb 5, 2025` in another year. */
export function shortDateLabel(timestamp: number, now: number): string {
  const date = new Date(timestamp);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(!sameYear && { year: "numeric" }),
  });
}

/** `Joined Oct 2 · created the Workspace`; the year shows only when it is not the current one. */
export function joinedLabel(member: WorkspaceMember, now: number): string {
  return `Joined ${shortDateLabel(member.joinedAt, now)} · ${VIA_LABEL[member.via]}`;
}

function plural(count: number, singular: string, many: string): string {
  return count === 1 ? singular : many;
}

/** Consequences listed in the Remove confirmation dialog: only items that actually apply (decision 0105). */
export function removalConsequences(memberName: string, impact: WorkspaceMemberImpact): string[] {
  const lines = [
    `${memberName} loses access right away.`,
    `Past comments stay, marked ${FORMER_MEMBER_LABEL}.`,
  ];
  if (impact.bots > 0) {
    lines.push(
      impact.inProgressAttempts > 0
        ? `${impact.bots} ${plural(impact.bots, "Bot leaves", "Bots leave")} and ${impact.inProgressAttempts} in-progress ${plural(impact.inProgressAttempts, "attempt stops", "attempts stop")}.`
        : `${impact.bots} ${plural(impact.bots, "Bot leaves", "Bots leave")} this Workspace.`,
    );
  }
  if (impact.reviewRequests > 0) {
    lines.push(
      `${impact.reviewRequests} ${plural(impact.reviewRequests, "review request is", "review requests are")} canceled.`,
    );
  }
  if (impact.pendingInvitations > 0) {
    lines.push(
      `${impact.pendingInvitations} pending ${plural(impact.pendingInvitations, "invitation", "invitations")} ${memberName} sent ${plural(impact.pendingInvitations, "is", "are")} revoked.`,
    );
  }
  return lines;
}

/** Consequences listed in the Leave Workspace confirmation dialog: only items that actually apply. */
export function leaveConsequences(workspaceName: string, impact: WorkspaceMemberImpact): string[] {
  const lines = [
    `You lose access to ${workspaceName} right away.`,
    `Past comments stay, marked ${FORMER_MEMBER_LABEL}.`,
  ];
  if (impact.bots > 0) {
    lines.push(
      impact.inProgressAttempts > 0
        ? `${impact.bots} ${plural(impact.bots, "Bot leaves", "Bots leave")} and ${impact.inProgressAttempts} in-progress ${plural(impact.inProgressAttempts, "attempt stops", "attempts stop")}.`
        : `${impact.bots} ${plural(impact.bots, "Bot leaves", "Bots leave")} this Workspace.`,
    );
  }
  if (impact.reviewRequests > 0) {
    lines.push(
      `${impact.reviewRequests} ${plural(impact.reviewRequests, "review request is", "review requests are")} canceled.`,
    );
  }
  if (impact.pendingInvitations > 0) {
    lines.push(
      `${impact.pendingInvitations} pending ${plural(impact.pendingInvitations, "invitation", "invitations")} you sent ${plural(impact.pendingInvitations, "is", "are")} revoked.`,
    );
  }
  if (impact.openTasks > 0) {
    lines.push(
      `Your ${impact.openTasks} open ${plural(impact.openTasks, "Task is", "Tasks are")} left without an owner.`,
    );
  }
  return lines;
}

/** Body copy for the Member -> Guest confirmation popover (decision 0105). */
export function demoteToGuestMessage(memberName: string, botCount: number): string {
  if (botCount <= 0) return `${memberName} will no longer edit.`;
  return `${memberName} will no longer edit, and their ${botCount} ${plural(botCount, "Bot leaves", "Bots leave")} this Workspace.`;
}

/** Active members who may receive a removed member's open Tasks (Owners and Members, never Guests or the target). */
export function reassignCandidates(
  members: readonly WorkspaceMember[],
  targetAccountId: string,
): WorkspaceMember[] {
  return orderMembers(members).filter(
    (member) => member.accountId !== targetAccountId && member.role !== "guest",
  );
}

export interface FormattedMemberEvent {
  readonly letter: string;
  readonly text: string;
  readonly date: string;
}

function initialOf(name: string): string {
  return name.slice(0, 1).toLocaleUpperCase() || "?";
}

function formatJoinedEvent(
  event: WorkspaceMemberEvent,
  subject: string,
  actor: string | null,
): string {
  if (event.via === "lark") return `${subject} joined automatically with Lark`;
  if (event.via === "created") return `${subject} created the Workspace`;
  const asGuest = event.role === "guest" ? " as a Guest" : "";
  if (event.via === "link") return `${subject} joined${asGuest} via invite link`;
  if (event.via === "request") {
    return actor
      ? `${subject} joined${asGuest} via request, approved by ${actor}`
      : `${subject} joined${asGuest} via request`;
  }
  if (event.via === "transfer") return `${subject} became the Owner`;
  if (event.role === "guest") return `${subject} joined as a Guest via invitation`;
  return actor && actor !== subject
    ? `${subject} joined via invitation from ${actor}`
    : `${subject} joined via invitation`;
}

/** Formats one membership history row to match board DeskWorkspaceMembers. */
export function formatMemberEvent(event: WorkspaceMemberEvent, now: number): FormattedMemberEvent {
  const subject = event.subjectName ?? event.subjectEmail ?? FORMER_MEMBER_LABEL;
  const actor = event.actorName;
  const date = shortDateLabel(event.createdAt, now);
  switch (event.kind) {
    case "invited": {
      const roleLabel = event.role ? ROLE_LABEL[event.role] : "Member";
      const lead = actor ?? FORMER_MEMBER_LABEL;
      return {
        letter: initialOf(lead),
        text: `${lead} invited ${subject} as a ${roleLabel}`,
        date,
      };
    }
    case "joined":
      return {
        letter: initialOf(subject),
        text: formatJoinedEvent(event, subject, actor),
        date,
      };
    case "removed":
      return {
        letter: initialOf(subject),
        text: actor ? `${subject} was removed by ${actor}` : `${subject} was removed`,
        date,
      };
    case "left":
      return {
        letter: initialOf(subject),
        text: `${subject} left the Workspace`,
        date,
      };
    case "role_changed": {
      const roleLabel = event.role ? ROLE_LABEL[event.role] : "Member";
      const lead = actor ?? FORMER_MEMBER_LABEL;
      return {
        letter: initialOf(lead),
        text: `${lead} changed ${subject}’s role to ${roleLabel}`,
        date,
      };
    }
    case "transferred": {
      const lead = actor ?? FORMER_MEMBER_LABEL;
      return {
        letter: initialOf(lead),
        text: `${lead} transferred ownership to ${subject}`,
        date,
      };
    }
  }
}
