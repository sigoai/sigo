import { describe, expect, test } from "vitest";

import { FORMER_MEMBER_LABEL, resolveSpaceAuthor } from "../contract.ts";

describe("resolveSpaceAuthor", () => {
  const members = [
    { accountId: "acc-owner", name: "Leen" },
    { accountId: "acc-member", name: "Mei" },
  ];

  test("returns the active member name when the author is in the Space", () => {
    expect(resolveSpaceAuthor("acc-member", members)).toEqual({ name: "Mei", former: false });
    const byId = new Map(members.map((member) => [member.accountId, member]));
    expect(resolveSpaceAuthor("acc-owner", byId)).toEqual({ name: "Leen", former: false });
  });

  test("returns Former member when the author has left or is missing", () => {
    expect(resolveSpaceAuthor("acc-removed", members)).toEqual({
      name: FORMER_MEMBER_LABEL,
      former: true,
    });
    expect(resolveSpaceAuthor(null, members)).toEqual({
      name: FORMER_MEMBER_LABEL,
      former: true,
    });
    expect(resolveSpaceAuthor(undefined, members)).toEqual({
      name: FORMER_MEMBER_LABEL,
      former: true,
    });
  });
});
