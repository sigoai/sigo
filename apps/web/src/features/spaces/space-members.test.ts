import type { SpaceMember } from "@sigo/spaces/contract";
import { describe, expect, it } from "vitest";

import { filterMembers, joinedLabel, memberCounts, orderMembers } from "./space-members.ts";

// Expected order, counts, and copy come from board DeskBoardMembers and decision 0105.

function member(overrides: Partial<SpaceMember> & Pick<SpaceMember, "name">): SpaceMember {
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
    expect(joinedLabel(LEEN, now)).toBe("Joined Oct 3 · created the Space");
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
