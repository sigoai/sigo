import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, test, vi } from "vitest";

import { WorkspaceJoinView } from "./workspace-join-page.tsx";

vi.mock("@tanstack/react-router", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
  return {
    ...actual,
    Link: ({ children, to, ...props }: { children: ReactNode; to: string }) => (
      <a href={to} {...props}>
        {children}
      </a>
    ),
  };
});

test.each(["expired", "revoked", "linkOff"] as const)(
  "An ended %s lets a signed-in recipient verify before requesting access",
  async (kind) => {
    const user = userEvent.setup();
    const onRequestAccess = vi.fn();
    const viewer = { email: "mei@example.com", name: "Mei" };
    render(
      <WorkspaceJoinView
        state={kind === "expired" ? { kind, viewer, inviterName: "Leen" } : { kind, viewer }}
        service={new URL("https://api.sigo.sh")}
        providers={[]}
        providersPending={false}
        actionPending={false}
        actionError="Verify your company in Lark to request access."
        verification="Continue with Lark"
        onJoin={vi.fn()}
        onDecline={vi.fn()}
        onRequestAccess={onRequestAccess}
        onOpenWorkspace={vi.fn()}
        onSignIn={vi.fn()}
        onUseAnotherAccount={vi.fn()}
        onUpgrade={vi.fn()}
        onNotNow={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Continue with Lark" }));
    expect(onRequestAccess).toHaveBeenCalledTimes(1);
  },
);

describe("WorkspaceJoinView upgrade state", () => {
  test("renders WebWorkspaceJoin upgrade copy, Upgrade to join, and Not now", async () => {
    const user = userEvent.setup();
    const onUpgrade = vi.fn();
    const onNotNow = vi.fn();

    render(
      <WorkspaceJoinView
        state={{
          kind: "upgrade",
          workspace: { id: "s1", name: "Payments", color: "tile-1", memberCount: 5 },
          role: "member",
          inviterName: "Leen",
          invitedEmail: "mei@example.com",
          members: [{ name: "Leen" }, { name: "Ken" }, { name: "Ana" }, { name: "Sam" }],
          viewer: { email: "mei@example.com", name: "Mei" },
          joinedWorkspaceName: "Design Crit",
        }}
        service={new URL("https://api.sigo.sh")}
        providers={[]}
        providersPending={false}
        actionPending={false}
        actionError={undefined}
        onJoin={vi.fn()}
        onDecline={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSignIn={vi.fn()}
        onUseAnotherAccount={vi.fn()}
        onUpgrade={onUpgrade}
        onNotNow={onNotNow}
      />,
    );

    expect(
      screen.getByRole("heading", { name: "Leen invited you to join Payments as a Member" }),
    ).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      "You're already a member of Design Crit. On Free, you can join one other Workspace as a Member.",
    );
    expect(screen.queryByRole("button", { name: /Join Payments/ })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Upgrade to join" }));
    await user.click(screen.getByRole("button", { name: "Not now" }));
    expect(onUpgrade).toHaveBeenCalledTimes(1);
    expect(onNotNow).toHaveBeenCalledTimes(1);
  });
});
