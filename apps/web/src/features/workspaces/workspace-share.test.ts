import type {
  WorkspaceCollaborator,
  WorkspaceInvitation,
  WorkspaceMember,
} from "@sigo/workspaces/contract";
import { describe, expect, it } from "vitest";

import {
  buildAvatarStack,
  buildSharePeopleRows,
  filterCollaboratorSuggestions,
  shareInvitationSubLabel,
} from "./workspace-share.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = 1_700_000_000_000;

const MEMBERS: WorkspaceMember[] = [
  {
    accountId: "a-sam",
    name: "Sam",
    email: "sam@example.com",
    role: "guest",
    via: "invitation",
    joinedAt: 5,
    you: false,
  },
  {
    accountId: "a-leen",
    name: "Leen",
    email: "leen@example.com",
    role: "owner",
    via: "created",
    joinedAt: 1,
    you: true,
  },
  {
    accountId: "a-ken",
    name: "Ken",
    email: "ken@example.com",
    role: "member",
    via: "invitation",
    joinedAt: 3,
    you: false,
  },
  {
    accountId: "a-mei",
    name: "Mei",
    email: "mei@example.com",
    role: "member",
    via: "invitation",
    joinedAt: 4,
    you: false,
  },
  {
    accountId: "a-ana",
    name: "Ana",
    email: "ana@example.com",
    role: "member",
    via: "invitation",
    joinedAt: 2,
    you: false,
  },
];

describe("workspace-share helpers", () => {
  it("builds a 4-avatar stack with overflow count ordered Owner first then alphabetically", () => {
    const stack = buildAvatarStack(MEMBERS);
    expect(stack.visible.map((m) => m.name)).toEqual(["Leen", "Ana", "Ken", "Mei"]);
    expect(stack.overflow).toBe(1);
    expect(stack.total).toBe(5);
  });

  it("filters collaborator suggestions by query while excluding current members and existing chips", () => {
    const collaborators: WorkspaceCollaborator[] = [
      { accountId: "a-ken", name: "Ken", email: "ken@example.com" },
      { accountId: "c-joy", name: "Joy Chen", email: "joy.chen@example.com" },
      { accountId: "c-jordan", name: "Jordan Lee", email: "jordan@example.com" },
      { accountId: "c-jonas", name: "Jonas", email: "jonas@example.com" },
    ];
    expect(filterCollaboratorSuggestions(collaborators, MEMBERS, [], "")).toEqual([]);
    expect(
      filterCollaboratorSuggestions(
        collaborators,
        MEMBERS,
        [{ raw: "jonas@example.com", normalized: "jonas@example.com", kind: "valid" }],
        "jo",
      ).map((item) => item.email),
    ).toEqual(["joy.chen@example.com", "jordan@example.com"]);
    // Already a member by accountId (even when Member view omits emails).
    const membersWithoutEmail = MEMBERS.map(({ email: _email, ...rest }) => rest);
    expect(filterCollaboratorSuggestions(collaborators, membersWithoutEmail, [], "ken")).toEqual(
      [],
    );
  });

  it("places freshly invited and failed rows right under Owner and formats expiry copy", () => {
    const invitations: WorkspaceInvitation[] = [
      {
        id: "inv-old",
        workspaceId: "s1",
        email: "tom@example.com",
        role: "member",
        invitedBy: { accountId: "a-leen", name: "Leen" },
        createdAt: NOW - DAY,
        expiresAt: NOW + 6 * DAY + HOUR,
        canRevoke: true,
      },
      {
        id: "inv-new",
        workspaceId: "s1",
        email: "jonas@example.com",
        role: "member",
        invitedBy: { accountId: "a-leen", name: "Leen" },
        createdAt: NOW,
        expiresAt: NOW + 7 * DAY,
        canRevoke: true,
      },
    ];
    expect(shareInvitationSubLabel(NOW + 6 * DAY + HOUR, NOW)).toBe("Invited · expires in 6 days");
    expect(shareInvitationSubLabel(NOW + 6 * DAY + HOUR, NOW, true)).toBe(
      "Invited · needs to upgrade to join",
    );

    const rows = buildSharePeopleRows({
      members: MEMBERS,
      invitations,
      failed: [{ email: "fail@example.com", role: "guest", message: "Could not send email" }],
      freshEmails: new Set(["jonas@example.com"]),
      now: NOW,
    });
    expect(
      rows.map((row) =>
        row.kind === "member"
          ? `M:${row.member.name}`
          : `P:${row.pending.email}:${row.pending.fresh ? "fresh" : "old"}${row.pending.failed ? ":failed" : ""}`,
      ),
    ).toEqual([
      "M:Leen",
      "P:fail@example.com:fresh:failed",
      "P:jonas@example.com:fresh",
      "M:Ana",
      "M:Ken",
      "M:Mei",
      "M:Sam",
      "P:tom@example.com:old",
    ]);
  });
});
