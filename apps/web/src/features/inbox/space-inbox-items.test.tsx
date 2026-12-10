import type { AccountNotification, SpaceInboxItem } from "@sigo/spaces/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  SpaceInboxItemRow,
  SpaceNotificationRow,
  spaceInboxItemTitle,
  spaceNotificationTitle,
} from "./space-inbox-items.tsx";

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const INVITATION: SpaceInboxItem = {
  kind: "invitation",
  id: "inv-1",
  space: { id: "s1", name: "Payments", color: "tile-1" },
  inviterName: "Leen",
  role: "member",
  canJoin: true,
  createdAt: NOW - 2 * MINUTE,
  expiresAt: NOW + 7 * 24 * HOUR,
};

const JOINED_NOTIFICATION: AccountNotification = {
  id: "notif-1",
  kind: "invitation_accepted",
  space: { id: "s2", name: "Design Crit", color: "tile-3" },
  actorName: "Leen",
  createdAt: NOW - 3 * MINUTE,
};

const REMOVED_NOTIFICATION: AccountNotification = {
  id: "notif-2",
  kind: "removed_from_space",
  space: { id: "s1", name: "Payments", color: "tile-1" },
  createdAt: NOW - 2 * HOUR,
};

describe("SpaceInboxItemRow", () => {
  it("renders a Needs you invitation with Join and Decline actions matching DeskInboxSpaceItems", () => {
    const onJoin = vi.fn();
    const onDecline = vi.fn();
    const onUpgrade = vi.fn();

    render(
      <SpaceInboxItemRow
        item={INVITATION}
        now={NOW}
        pending={false}
        onJoin={onJoin}
        onDecline={onDecline}
        onUpgrade={onUpgrade}
      />,
    );

    expect(spaceInboxItemTitle(INVITATION)).toBe("Leen invited you to Payments");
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
      <SpaceInboxItemRow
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
      <SpaceInboxItemRow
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
});

describe("SpaceNotificationRow", () => {
  it("renders invitation_accepted and removed_from_space notifications as single lines that clear on click", () => {
    const onRead = vi.fn();

    const { rerender } = render(
      <SpaceNotificationRow notification={JOINED_NOTIFICATION} now={NOW} onRead={onRead} />,
    );
    expect(spaceNotificationTitle(JOINED_NOTIFICATION)).toBe("Leen joined Design Crit");
    expect(screen.getByText("3m")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Leen joined Design Crit/ }));
    expect(onRead).toHaveBeenCalledWith(JOINED_NOTIFICATION);

    rerender(
      <SpaceNotificationRow notification={REMOVED_NOTIFICATION} now={NOW} onRead={onRead} />,
    );
    expect(spaceNotificationTitle(REMOVED_NOTIFICATION)).toBe("You were removed from Payments");
    expect(screen.getByText("2h")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /You were removed from Payments/ }));
    expect(onRead).toHaveBeenCalledWith(REMOVED_NOTIFICATION);
  });
});
