import { describe, expect, it } from "vitest";

import {
  deriveInviteLinkJoinState,
  deriveWorkspaceJoinState,
  invitationHeading,
  inviteLinkHeading,
  memberAvatarSlots,
  memberPresenceSummary,
} from "./workspace-join-state.ts";

const WORKSPACE = { id: "s1", name: "Payments", color: "tile-1" as const, memberCount: 5 };
const BASE_PENDING = {
  status: "pending" as const,
  invitationId: "inv-1",
  workspace: WORKSPACE,
  role: "member" as const,
  invitedEmail: "mei@example.com",
  inviterName: "Leen",
  members: [{ name: "Leen" }, { name: "Ken" }, { name: "Ana" }, { name: "Sam" }],
  expiresAt: 1_700_000_000_000,
};

describe("deriveWorkspaceJoinState", () => {
  it("maps every preview outcome to the 7 WebWorkspaceJoin states", () => {
    expect(deriveWorkspaceJoinState(BASE_PENDING).kind).toBe("signedOut");
    expect(
      deriveWorkspaceJoinState({
        ...BASE_PENDING,
        viewer: {
          email: "mei@example.com",
          name: "Mei",
          alreadyMember: false,
          emailMatches: true,
          canJoin: true,
        },
      }).kind,
    ).toBe("ready");
    expect(
      deriveWorkspaceJoinState({
        ...BASE_PENDING,
        viewer: {
          email: "mei@example.com",
          name: "Mei",
          alreadyMember: false,
          emailMatches: true,
          canJoin: false,
          joinedWorkspaceName: "Design Crit",
        },
      }),
    ).toMatchObject({
      kind: "upgrade",
      joinedWorkspaceName: "Design Crit",
    });
    expect(
      deriveWorkspaceJoinState({
        ...BASE_PENDING,
        viewer: {
          email: "mei.w@gmail.com",
          name: "Mei",
          alreadyMember: false,
          emailMatches: false,
          canJoin: true,
        },
      }).kind,
    ).toBe("otherAccount");
    expect(
      deriveWorkspaceJoinState(
        {
          ...BASE_PENDING,
          viewer: {
            email: "mei.w@gmail.com",
            name: "Mei",
            alreadyMember: false,
            emailMatches: false,
            canJoin: false,
            joinedWorkspaceName: "Design Crit",
          },
        },
        undefined,
        true,
      ),
    ).toMatchObject({
      kind: "upgrade",
      joinedWorkspaceName: "Design Crit",
    });
    expect(deriveWorkspaceJoinState({ status: "expired", inviterName: "Leen" }).kind).toBe(
      "expired",
    );
    expect(deriveWorkspaceJoinState({ status: "revoked" }).kind).toBe("revoked");
    expect(
      deriveWorkspaceJoinState({
        status: "alreadyMember",
        workspace: WORKSPACE,
        viewer: { email: "mei@example.com", name: "Mei" },
      }).kind,
    ).toBe("alreadyMember");
    expect(
      deriveWorkspaceJoinState(
        {
          ...BASE_PENDING,
          viewer: {
            email: "mei@example.com",
            name: "Mei",
            alreadyMember: false,
            emailMatches: true,
            canJoin: true,
          },
        },
        WORKSPACE,
      ).kind,
    ).toBe("joined");
  });

  it("formats headings, avatar stacks, and member presence summaries", () => {
    expect(invitationHeading("Leen", "Payments", "member")).toBe(
      "Leen invited you to join Payments as a Member",
    );
    expect(invitationHeading("Leen", "Payments", "guest")).toBe(
      "Leen invited you to join Payments as a Guest",
    );
    expect(memberAvatarSlots(BASE_PENDING.members, 5)).toEqual([
      { id: "member-0-Leen", label: "L", overflow: false },
      { id: "member-1-Ken", label: "K", overflow: false },
      { id: "member-2-Ana", label: "A", overflow: false },
      { id: "overflow", label: "+2", overflow: true },
    ]);
    expect(memberPresenceSummary(BASE_PENDING.members, 5)).toBe("Leen, Ken, and 3 others are here");
    expect(memberPresenceSummary([{ name: "Leen" }, { name: "Ken" }], 2)).toBe(
      "Leen and Ken are here",
    );
    expect(memberPresenceSummary([{ name: "Leen" }], 1)).toBe("Leen is here");
    expect(inviteLinkHeading("Payments")).toBe("You're invited to join Payments");
  });

  it("maps Invite link preview outcomes to WebWorkspaceJoin source=link states", () => {
    const activeLink = {
      status: "active" as const,
      workspace: WORKSPACE,
      role: "member" as const,
      members: BASE_PENDING.members,
      expiresAt: null,
    };

    expect(deriveInviteLinkJoinState(activeLink)).toMatchObject({
      kind: "signedOut",
      source: "link",
      workspace: WORKSPACE,
    });

    expect(
      deriveInviteLinkJoinState({
        ...activeLink,
        viewer: { email: "mei@example.com", name: "Mei", alreadyMember: false, canJoin: true },
      }),
    ).toMatchObject({
      kind: "ready",
      source: "link",
      workspace: WORKSPACE,
    });

    expect(
      deriveInviteLinkJoinState({
        ...activeLink,
        viewer: {
          email: "mei@example.com",
          name: "Mei",
          alreadyMember: false,
          canJoin: false,
          joinedWorkspaceName: "Design Crit",
        },
      }),
    ).toMatchObject({
      kind: "upgrade",
      source: "link",
      workspace: WORKSPACE,
      joinedWorkspaceName: "Design Crit",
    });

    expect(
      deriveInviteLinkJoinState({
        status: "alreadyMember",
        workspace: WORKSPACE,
        viewer: { email: "mei@example.com", name: "Mei" },
      }).kind,
    ).toBe("alreadyMember");

    expect(
      deriveInviteLinkJoinState(
        {
          ...activeLink,
          viewer: { email: "mei@example.com", name: "Mei", alreadyMember: false, canJoin: true },
        },
        WORKSPACE,
      ).kind,
    ).toBe("joined");

    expect(
      deriveInviteLinkJoinState({
        status: "linkOff",
        viewer: { email: "mei@example.com", name: "Mei" },
      }),
    ).toEqual({
      kind: "linkOff",
      viewer: { email: "mei@example.com", name: "Mei" },
    });
  });
});
