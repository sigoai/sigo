import { createTestQueryClient } from "@sigo/state/testing";
import type { Workspace, WorkspaceMember } from "@sigo/workspaces/contract";
import { createWorkspacesApi } from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { WorkspaceInviteDialog } from "./workspace-invite-dialog.tsx";
import { WorkspaceMembersSettings } from "./workspace-members-settings.tsx";

const WORKSPACE: Workspace = {
  id: "s-pay",
  name: "Payments",
  key: "PAY",
  address: "pay",
  formerAddresses: [],
  color: "tile-1",
  version: 1,
  role: "owner",
  memberCount: 2,
  membersCanInvite: true,
  canInvite: true,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

const MEMBERS: WorkspaceMember[] = [
  {
    accountId: "a-leen",
    name: "Leen",
    email: "leen@example.com",
    role: "owner",
    via: "created",
    joinedAt: 1_700_000_000_000,
    you: true,
  },
  {
    accountId: "a-sam",
    name: "Sam",
    email: "sam@studio.dev",
    role: "guest",
    via: "invitation",
    joinedAt: 1_700_000_100_000,
    you: false,
    needsUpgradeForMember: true,
  },
];

describe("Workspace quota UI in Invite dialog and Members page (SIGO-590)", () => {
  test("WorkspaceInviteDialog flags over-quota chips with attention dot, note, and Invite as Guest instead", async () => {
    const user = userEvent.setup();
    const sentBodies: unknown[] = [];
    const api = createWorkspacesApi({
      origin: "https://api.test",
      fetch: async (request) => {
        const url = new URL(request.url);
        if (url.pathname === "/v1/workspaces/s-pay/invitations/check") {
          return Response.json({
            results: [{ email: "priya@example.com", needsUpgrade: true }],
          });
        }
        if (url.pathname === "/v1/workspaces/s-pay/invitations" && request.method === "POST") {
          sentBodies.push(await request.json());
          return Response.json({
            results: [
              {
                email: "priya@example.com",
                status: "sent",
                needsUpgrade: false,
                invitation: {
                  id: "inv-1",
                  workspaceId: "s-pay",
                  email: "priya@example.com",
                  role: "guest",
                  invitedBy: { accountId: "a-leen", name: "Leen" },
                  createdAt: 1_700_000_200_000,
                  expiresAt: 1_700_604_800_000,
                  canRevoke: true,
                },
              },
            ],
          });
        }
        return Response.json([]);
      },
    });
    const queryClient = createTestQueryClient();
    const onOpenChange = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceInviteDialog
          api={api}
          workspace={WORKSPACE}
          members={MEMBERS}
          open
          onOpenChange={onOpenChange}
        />
      </QueryClientProvider>,
    );

    const input = screen.getByRole("textbox", { name: "Add emails" });
    await user.type(input, "priya@example.com{Enter}");

    await waitFor(() => {
      expect(
        screen.getByText("priya@example.com needs to upgrade to join as a Member"),
      ).toBeVisible();
    });
    // Over-quota chip is still sendable as Member.
    expect(screen.getByRole("button", { name: "Invite" })).toBeEnabled();

    // Clicking "Invite as Guest instead" switches role to Guest and clears the quota warning.
    await user.click(screen.getByRole("button", { name: "Invite as Guest instead" }));
    expect(screen.queryByText("priya@example.com needs to upgrade to join as a Member")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Invite" }));
    await waitFor(() => {
      expect(sentBodies).toEqual([{ emails: ["priya@example.com"], role: "guest" }]);
    });
  });

  test("WorkspaceMembersSettings disables Guest -> Member when needsUpgradeForMember is true and explains why", async () => {
    const user = userEvent.setup();
    const api = createWorkspacesApi({
      origin: "https://api.test",
      fetch: async (request) => {
        const url = new URL(request.url);
        if (url.pathname === "/v1/workspaces/s-pay/members") {
          return Response.json(MEMBERS);
        }
        if (url.pathname === "/v1/workspaces/s-pay/invitations") {
          return Response.json([]);
        }
        if (url.pathname === "/v1/workspaces/s-pay/members/events") {
          return Response.json([]);
        }
        return Response.json([]);
      },
    });
    const queryClient = createTestQueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceMembersSettings api={api} workspace={WORKSPACE} />
      </QueryClientProvider>,
    );

    const roleTrigger = await screen.findByRole("button", { name: "Role for Sam: Guest" });
    await user.click(roleTrigger);

    const memberOption = await screen.findByRole("menuitemradio", {
      name: /Member.*Sam needs to upgrade to become a Member/,
    });
    expect(memberOption).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitemradio", { name: "Guest" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});
