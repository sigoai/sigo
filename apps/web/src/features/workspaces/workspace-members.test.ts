import type { WorkspaceMember, WorkspaceMemberEvent } from "@sigo/workspaces/contract";
import { describe, expect, it } from "vitest";

import {
  demoteToGuestMessage,
  filterMembers,
  formatMemberEvent,
  joinedLabel,
  leaveConsequences,
  memberCounts,
  orderMembers,
  reassignCandidates,
  removalConsequences,
} from "./workspace-members.ts";

// Expected order, counts, and copy come from board DeskWorkspaceMembers and decision 0105.

function member(
  overrides: Partial<WorkspaceMember> & Pick<WorkspaceMember, "name">,
): WorkspaceMember {
  return {
    accountId: overrides.name.toLowerCase(),
    role: "member",
    via: "invitation",
    joinedAt: Date.UTC(2026, 9, 3, 12),
    you: false,
    ...overrides,
  };
}

const LEEN = member({ name: "Leen", role: "owner", via: "created", email: "leen@example.com" });
const MEI = member({ name: "Mei", email: "mei@example.com", you: true });
const ANA = member({ name: "Ana", via: "link", email: "ana@example.com" });
const SAM = member({ name: "Sam", role: "guest", email: "sam@studio.dev" });

describe("orderMembers", () => {
  it("puts the Owner first, then you, then everyone by name", () => {
    expect(orderMembers([SAM, ANA, MEI, LEEN]).map(({ name }) => name)).toEqual([
      "Leen",
      "Mei",
      "Ana",
      "Sam",
    ]);
  });
});

describe("memberCounts and filterMembers", () => {
  const all = [LEEN, MEI, ANA, SAM];

  it("counts the Owner with Members and Guests apart", () => {
    expect(memberCounts(all)).toEqual({ all: 4, members: 3, guests: 1 });
  });

  it("filters by role and searches names and visible emails case-insensitively", () => {
    expect(filterMembers(all, "guests", "").map(({ name }) => name)).toEqual(["Sam"]);
    expect(filterMembers(all, "members", "").map(({ name }) => name)).toEqual([
      "Leen",
      "Mei",
      "Ana",
    ]);
    expect(filterMembers(all, "all", "  aN ").map(({ name }) => name)).toEqual(["Ana"]);
    expect(filterMembers(all, "all", "studio").map(({ name }) => name)).toEqual(["Sam"]);
    const withoutEmails = all.map(({ email: _email, ...rest }) => rest);
    expect(filterMembers(withoutEmails, "all", "studio")).toEqual([]);
    expect(filterMembers(all, "members", "sam")).toEqual([]);
  });
});

describe("joinedLabel", () => {
  const now = Date.UTC(2026, 11, 10, 12);

  it("names the date and how the person joined", () => {
    expect(joinedLabel(LEEN, now)).toBe("Joined Oct 3 · created the Workspace");
    expect(joinedLabel(ANA, now)).toBe("Joined Oct 3 · via invite link");
    expect(joinedLabel(member({ name: "Ken", via: "request" }), now)).toBe(
      "Joined Oct 3 · via request",
    );
  });

  it("adds the year for an earlier year", () => {
    expect(joinedLabel({ ...MEI, joinedAt: Date.UTC(2025, 1, 5, 12) }, now)).toBe(
      "Joined Feb 5, 2025 · via invitation",
    );
  });
});

describe("removalConsequences, leaveConsequences, and demoteToGuestMessage", () => {
  it("lists only the consequences that apply for removal", () => {
    expect(
      removalConsequences("Ken", {
        openTasks: 0,
        bots: 0,
        inProgressAttempts: 0,
        reviewRequests: 0,
        pendingInvitations: 0,
      }),
    ).toEqual(["Ken loses access right away.", "Past comments stay, marked Former member."]);

    expect(
      removalConsequences("Ken", {
        openTasks: 4,
        bots: 2,
        inProgressAttempts: 1,
        reviewRequests: 1,
        pendingInvitations: 2,
      }),
    ).toEqual([
      "Ken loses access right away.",
      "Past comments stay, marked Former member.",
      "2 Bots leave and 1 in-progress attempt stops.",
      "1 review request is canceled.",
      "2 pending invitations Ken sent are revoked.",
    ]);
  });

  it("lists only the consequences that apply when leaving", () => {
    expect(
      leaveConsequences("Payments", {
        openTasks: 0,
        bots: 0,
        inProgressAttempts: 0,
        reviewRequests: 0,
        pendingInvitations: 0,
      }),
    ).toEqual([
      "You lose access to Payments right away.",
      "Past comments stay, marked Former member.",
    ]);

    expect(
      leaveConsequences("Payments", {
        openTasks: 2,
        bots: 1,
        inProgressAttempts: 0,
        reviewRequests: 2,
        pendingInvitations: 1,
      }),
    ).toEqual([
      "You lose access to Payments right away.",
      "Past comments stay, marked Former member.",
      "1 Bot leaves this Workspace.",
      "2 review requests are canceled.",
      "1 pending invitation you sent is revoked.",
      "Your 2 open Tasks are left without an owner.",
    ]);
  });

  it("mentions Bots only when the member has Bots on the Workspace", () => {
    expect(demoteToGuestMessage("Ken", 2)).toBe(
      "Ken will no longer edit, and their 2 Bots leave this Workspace.",
    );
    expect(demoteToGuestMessage("Ken", 1)).toBe(
      "Ken will no longer edit, and their 1 Bot leaves this Workspace.",
    );
    expect(demoteToGuestMessage("Ken", 0)).toBe("Ken will no longer edit.");
  });

  it("only offers active Owners and Members other than the removed person for Task reassignment", () => {
    expect(
      reassignCandidates([LEEN, MEI, ANA, SAM], MEI.accountId).map(({ name }) => name),
    ).toEqual(["Leen", "Ana"]);
  });
});

describe("formatMemberEvent", () => {
  const now = Date.UTC(2026, 11, 10, 12);
  const baseEvent = (overrides: Partial<WorkspaceMemberEvent>): WorkspaceMemberEvent => ({
    id: "e1",
    kind: "joined",
    actorAccountId: "leen",
    actorName: "Leen",
    subjectAccountId: "mei",
    subjectName: "Mei",
    subjectEmail: null,
    role: "member",
    via: "invitation",
    createdAt: Date.UTC(2026, 11, 5, 12),
    ...overrides,
  });

  it("formats joined, removed, left, role_changed, and transferred events to match DeskWorkspaceMembers", () => {
    expect(
      formatMemberEvent(
        baseEvent({
          subjectAccountId: "leen",
          subjectName: "Leen",
          role: "owner",
          via: "created",
        }),
        now,
      ),
    ).toEqual({ letter: "L", text: "Leen created the Workspace", date: "Dec 5" });

    expect(formatMemberEvent(baseEvent({}), now)).toEqual({
      letter: "M",
      text: "Mei joined via invitation from Leen",
      date: "Dec 5",
    });

    expect(
      formatMemberEvent(
        baseEvent({
          subjectName: "Sam",
          role: "guest",
          via: "invitation",
        }),
        now,
      ),
    ).toEqual({ letter: "S", text: "Sam joined as a Guest via invitation", date: "Dec 5" });

    expect(
      formatMemberEvent(
        baseEvent({
          kind: "removed",
          actorName: "Leen",
          subjectName: "Rui",
          via: null,
        }),
        now,
      ),
    ).toEqual({ letter: "R", text: "Rui was removed by Leen", date: "Dec 5" });

    expect(
      formatMemberEvent(
        baseEvent({
          kind: "left",
          actorName: "Mei",
          subjectName: "Mei",
          via: null,
        }),
        now,
      ),
    ).toEqual({ letter: "M", text: "Mei left the Workspace", date: "Dec 5" });

    expect(
      formatMemberEvent(
        baseEvent({
          kind: "role_changed",
          actorName: "Leen",
          subjectName: "Ken",
          role: "guest",
          via: null,
        }),
        now,
      ),
    ).toEqual({ letter: "L", text: "Leen changed Ken’s role to Guest", date: "Dec 5" });
  });
});
