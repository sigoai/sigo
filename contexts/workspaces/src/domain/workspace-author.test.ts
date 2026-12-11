import { describe, expect, test } from "vitest";

import { FORMER_MEMBER_LABEL, resolveWorkspaceAuthor } from "../contract.ts";

describe("resolveWorkspaceAuthor", () => {
  const members = [
    { accountId: "acc-owner", name: "Leen" },
    { accountId: "acc-member", name: "Mei" },
  ];

  test("returns the active member name when the author is in the Workspace", () => {
    expect(resolveWorkspaceAuthor("acc-member", members)).toEqual({ name: "Mei", former: false });
    const byId = new Map(members.map((member) => [member.accountId, member]));
    expect(resolveWorkspaceAuthor("acc-owner", byId)).toEqual({ name: "Leen", former: false });
  });

  test("returns Former member when the author has left or is missing", () => {
    expect(resolveWorkspaceAuthor("acc-removed", members)).toEqual({
      name: FORMER_MEMBER_LABEL,
      former: true,
    });
    expect(resolveWorkspaceAuthor(null, members)).toEqual({
      name: FORMER_MEMBER_LABEL,
      former: true,
    });
    expect(resolveWorkspaceAuthor(undefined, members)).toEqual({
      name: FORMER_MEMBER_LABEL,
      former: true,
    });
  });
});
