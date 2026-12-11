import type { WorkspaceInvitation, WorkspaceMember } from "@sigo/workspaces/contract";
import { describe, expect, it } from "vitest";

import {
  appendEmailChips,
  applyQuotaToEmailChips,
  filterInvitations,
  invitationExpiryLabel,
  isInvitationExpiringSoon,
  isSendableEmailChip,
  splitEmailTokens,
} from "./workspace-invitations.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const MEMBERS: WorkspaceMember[] = [
  {
    accountId: "a1",
    name: "Leen",
    email: "leen@example.com",
    role: "owner",
    via: "created",
    joinedAt: 1000,
    you: true,
  },
  {
    accountId: "a2",
    name: "Ken",
    email: "ken@example.com",
    role: "member",
    via: "invitation",
    joinedAt: 2000,
    you: false,
  },
];

describe("workspace-invitations helpers", () => {
  it("splits comma, workspace, and newline-separated emails and classifies valid, malformed, and alreadyMember chips", () => {
    expect(splitEmailTokens("a@b.com, c@d.com\ne@f.com  g@h.com")).toEqual([
      "a@b.com",
      "c@d.com",
      "e@f.com",
      "g@h.com",
    ]);

    const chips = appendEmailChips(
      [],
      "jonas@example.com, bad-email, KEN@example.com, jonas@example.com",
      MEMBERS,
    );
    expect(chips).toEqual([
      { raw: "jonas@example.com", normalized: "jonas@example.com", kind: "valid" },
      { raw: "bad-email", normalized: "bad-email", kind: "malformed" },
      {
        raw: "KEN@example.com",
        normalized: "ken@example.com",
        kind: "alreadyMember",
        memberName: "Ken",
      },
    ]);
  });

  it("formats expiry labels and flags invitations under 24 hours", () => {
    const now = 1_700_000_000_000;
    expect(invitationExpiryLabel(now + 6 * DAY + 3 * HOUR, now)).toBe("Expires in 6 days");
    expect(isInvitationExpiringSoon(now + 6 * DAY, now)).toBe(false);

    expect(invitationExpiryLabel(now + 18 * HOUR, now)).toBe("Expires in 18 hours");
    expect(isInvitationExpiringSoon(now + 18 * HOUR, now)).toBe(true);

    expect(invitationExpiryLabel(now + 20 * 60 * 1000, now)).toBe("Expires in < 1 hour");
    expect(isInvitationExpiringSoon(now + 20 * 60 * 1000, now)).toBe(true);
  });

  it("filters pending invitations by email and inviter name", () => {
    const list: WorkspaceInvitation[] = [
      {
        id: "i1",
        workspaceId: "s1",
        email: "dana@example.com",
        role: "member",
        invitedBy: { accountId: "a2", name: "Ken" },
        createdAt: 100,
        expiresAt: 200,
        canRevoke: true,
      },
      {
        id: "i2",
        workspaceId: "s1",
        email: "tomas@example.com",
        role: "guest",
        invitedBy: { accountId: "a1", name: "Leen" },
        createdAt: 100,
        expiresAt: 200,
        canRevoke: true,
      },
    ];
    expect(filterInvitations(list, "TOMAS").map((i) => i.id)).toEqual(["i2"]);
    expect(filterInvitations(list, "ken").map((i) => i.id)).toEqual(["i1"]);
  });

  it("marks over-quota chips only for member role while keeping them sendable, and clears them for guest role", () => {
    const base = appendEmailChips([], "priya@example.com, jonas@example.com, bad-email", MEMBERS);
    const quota = new Set(["priya@example.com"]);
    const asMember = applyQuotaToEmailChips(base, quota, "member");
    expect(asMember.map((chip) => [chip.normalized, chip.kind, isSendableEmailChip(chip)])).toEqual(
      [
        ["priya@example.com", "quota", true],
        ["jonas@example.com", "valid", true],
        ["bad-email", "malformed", false],
      ],
    );
    const asGuest = applyQuotaToEmailChips(asMember, quota, "guest");
    expect(asGuest.map((chip) => [chip.normalized, chip.kind])).toEqual([
      ["priya@example.com", "valid"],
      ["jonas@example.com", "valid"],
      ["bad-email", "malformed"],
    ]);
  });
});
