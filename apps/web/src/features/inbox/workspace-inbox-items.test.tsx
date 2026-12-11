import type { AccountNotification, WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  WorkspaceInboxItemRow,
  WorkspaceNotificationRow,
  workspaceInboxItemTitle,
  workspaceNotificationTitle,
} from "./workspace-inbox-items.tsx";

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const INVITATION: WorkspaceInboxItem = {
  kind: "invitation",
  id: "inv-1",
  workspace: { id: "s1", name: "Payments", color: "tile-1" },
  inviterName: "Leen",
  role: "member",
  canJoin: true,
  createdAt: NOW - 2 * MINUTE,
  expiresAt: NOW + 7 * 24 * HOUR,
};

const ACCESS_REQUEST: WorkspaceInboxItem = {
  kind: "access_request",
  id: "req-1",
  workspace: { id: "s2", name: "Design Crit", color: "tile-3" },
  requester: { accountId: "a-ken", name: "Ken", email: "ken@example.com" },
  message: "Joining the review",
  createdAt: NOW - 9 * MINUTE,
};

const TRANSFER: WorkspaceInboxItem = {
  kind: "ownership_transfer",
  id: "tr-1",
  workspace: { id: "s2", name: "Design Crit", color: "tile-3" },
  fromName: "Ana",
  canOwn: true,
  ownedWorkspaceCount: 4,
  createdAt: NOW - HOUR,
};

const JOINED_NOTIFICATION: AccountNotification = {
  id: "notif-1",
  kind: "invitation_accepted",
  workspace: { id: "s2", name: "Design Crit", color: "tile-3" },
  actorName: "Leen",
  createdAt: NOW - 3 * MINUTE,
};

const REMOVED_NOTIFICATION: AccountNotification = {
  id: "notif-2",
  kind: "removed_from_workspace",
  workspace: { id: "s1", name: "Payments", color: "tile-1" },
  createdAt: NOW - 2 * HOUR,
};

const APPROVED_NOTIFICATION: AccountNotification = {
  id: "notif-3",
  kind: "access_request_approved",
  workspace: { id: "s1", name: "Payments", color: "tile-1" },
  actorName: "Leen",
  createdAt: NOW - 5 * MINUTE,
};

const DECLINED_NOTIFICATION: AccountNotification = {
  id: "notif-4",
  kind: "access_request_declined",
  workspace: { id: "s1", name: "Payments", color: "tile-1" },
  actorName: "Ken",
  createdAt: NOW - 40 * MINUTE,
};

const TRANSFER_ACCEPTED_NOTIFICATION: AccountNotification = {
  id: "notif-5",
  kind: "transfer_accepted",
  workspace: { id: "s1", name: "Payments", color: "tile-1" },
  actorName: "Mei",
  createdAt: NOW - 5 * MINUTE,
};

const TRANSFER_DECLINED_NOTIFICATION: AccountNotification = {
  id: "notif-6",
  kind: "transfer_declined",
  workspace: { id: "s1", name: "Payments", color: "tile-1" },
  actorName: "Ken",
  createdAt: NOW - 10 * MINUTE,
};

describe("WorkspaceInboxItemRow", () => {
  it("renders a Needs you invitation with Join and Decline actions matching DeskInboxWorkspaceItems", () => {
    const onJoin = vi.fn();
    const onDecline = vi.fn();
    const onUpgrade = vi.fn();

    render(
      <WorkspaceInboxItemRow
        item={INVITATION}
        now={NOW}
        pending={false}
        onJoin={onJoin}
        onDecline={onDecline}
        onUpgrade={onUpgrade}
      />,
    );

    expect(workspaceInboxItemTitle(INVITATION)).toBe("Leen invited you to Payments");
    expect(screen.getByRole("article", { name: "Leen invited you to Payments" })).toBeVisible();
    expect(screen.getByText("2m")).toBeVisible();
    const actions = screen.getByRole("group", {
      name: "Actions for Leen invited you to Payments",
    });
    expect(actions).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(onJoin).toHaveBeenCalledWith("inv-1");

    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onDecline).toHaveBeenCalledWith("inv-1");
    expect(onUpgrade).not.toHaveBeenCalled();
  });

  it("switches Join to Upgrade to join when over join quota", () => {
    const onJoin = vi.fn();
    const onDecline = vi.fn();
    const onUpgrade = vi.fn();

    render(
      <WorkspaceInboxItemRow
        item={{ ...INVITATION, canJoin: false }}
        now={NOW}
        pending={false}
        onJoin={onJoin}
        onDecline={onDecline}
        onUpgrade={onUpgrade}
      />,
    );

    expect(screen.queryByRole("button", { name: "Join" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to join" }));
    expect(onUpgrade).toHaveBeenCalledOnce();
    expect(onJoin).not.toHaveBeenCalled();
  });

  it("disables actions while a mutation is pending", () => {
    render(
      <WorkspaceInboxItemRow
        item={INVITATION}
        now={NOW}
        pending={true}
        onJoin={vi.fn()}
        onDecline={vi.fn()}
        onUpgrade={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Join" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Decline" })).toBeDisabled();
  });

  it("renders a Needs you access request with role selector, Approve, and Decline actions", () => {
    const onApproveRequest = vi.fn();
    const onDeclineRequest = vi.fn();

    render(
      <WorkspaceInboxItemRow
        item={ACCESS_REQUEST}
        now={NOW}
        pending={false}
        requestRole="guest"
        onJoin={vi.fn()}
        onDecline={vi.fn()}
        onUpgrade={vi.fn()}
        onApproveRequest={onApproveRequest}
        onDeclineRequest={onDeclineRequest}
      />,
    );

    expect(workspaceInboxItemTitle(ACCESS_REQUEST)).toBe("Ken asked to join Design Crit");
    expect(screen.getByRole("article", { name: "Ken asked to join Design Crit" })).toBeVisible();
    expect(screen.getByText("“Joining the review”")).toBeVisible();
    expect(screen.getByRole("button", { name: "Role: Guest" })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(onApproveRequest).toHaveBeenCalledWith(ACCESS_REQUEST, "guest");

    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onDeclineRequest).toHaveBeenCalledWith(ACCESS_REQUEST);
  });

  it("renders a Needs you ownership transfer row with Transfer label and opens on click", () => {
    const onOpenTransfer = vi.fn();
    render(
      <WorkspaceInboxItemRow
        item={TRANSFER}
        now={NOW}
        pending={false}
        onJoin={vi.fn()}
        onDecline={vi.fn()}
        onUpgrade={vi.fn()}
        onOpenTransfer={onOpenTransfer}
      />,
    );

    expect(workspaceInboxItemTitle(TRANSFER)).toBe("Ana wants you to own Design Crit");
    expect(screen.getByRole("article", { name: "Ana wants you to own Design Crit" })).toBeVisible();
    expect(screen.getByText("Transfer")).toBeVisible();
    expect(screen.getByText("1h")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /Ana wants you to own Design Crit/ }));
    expect(onOpenTransfer).toHaveBeenCalledWith(TRANSFER);
  });
});

describe("WorkspaceNotificationRow", () => {
  it("renders Done notifications for join, removal, access requests, and ownership transfers", () => {
    const onRead = vi.fn();

    const { rerender } = render(
      <WorkspaceNotificationRow notification={JOINED_NOTIFICATION} now={NOW} onRead={onRead} />,
    );
    expect(workspaceNotificationTitle(JOINED_NOTIFICATION)).toBe("Leen joined Design Crit");
    expect(screen.getByText("3m")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Leen joined Design Crit/ }));
    expect(onRead).toHaveBeenCalledWith(JOINED_NOTIFICATION);

    rerender(
      <WorkspaceNotificationRow notification={REMOVED_NOTIFICATION} now={NOW} onRead={onRead} />,
    );
    expect(workspaceNotificationTitle(REMOVED_NOTIFICATION)).toBe("You were removed from Payments");
    expect(screen.getByText("2h")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /You were removed from Payments/ }));
    expect(onRead).toHaveBeenCalledWith(REMOVED_NOTIFICATION);

    rerender(
      <WorkspaceNotificationRow notification={APPROVED_NOTIFICATION} now={NOW} onRead={onRead} />,
    );
    expect(workspaceNotificationTitle(APPROVED_NOTIFICATION)).toBe("Leen approved your request");
    fireEvent.click(screen.getByRole("button", { name: /Leen approved your request/ }));
    expect(onRead).toHaveBeenCalledWith(APPROVED_NOTIFICATION);

    rerender(
      <WorkspaceNotificationRow notification={DECLINED_NOTIFICATION} now={NOW} onRead={onRead} />,
    );
    expect(workspaceNotificationTitle(DECLINED_NOTIFICATION)).toBe("Ken declined your request");
    fireEvent.click(screen.getByRole("button", { name: /Ken declined your request/ }));
    expect(onRead).toHaveBeenCalledWith(DECLINED_NOTIFICATION);

    rerender(
      <WorkspaceNotificationRow
        notification={TRANSFER_ACCEPTED_NOTIFICATION}
        now={NOW}
        onRead={onRead}
      />,
    );
    expect(workspaceNotificationTitle(TRANSFER_ACCEPTED_NOTIFICATION)).toBe(
      "Mei is now the Owner of Payments",
    );
    fireEvent.click(screen.getByRole("button", { name: /Mei is now the Owner of Payments/ }));
    expect(onRead).toHaveBeenCalledWith(TRANSFER_ACCEPTED_NOTIFICATION);

    rerender(
      <WorkspaceNotificationRow
        notification={TRANSFER_DECLINED_NOTIFICATION}
        now={NOW}
        onRead={onRead}
      />,
    );
    expect(workspaceNotificationTitle(TRANSFER_DECLINED_NOTIFICATION)).toBe(
      "Ken declined ownership of Payments",
    );
    fireEvent.click(screen.getByRole("button", { name: /Ken declined ownership of Payments/ }));
    expect(onRead).toHaveBeenCalledWith(TRANSFER_DECLINED_NOTIFICATION);
  });
});
