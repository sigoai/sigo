import type { AccountNotification, WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    createElement(name, props, props.children as never);
  return {
    Platform: { OS: "ios", Version: 18 },
    useWindowDimensions: () => ({ fontScale: 1 }),
    View: host("View"),
    Text: host("Text"),
    Pressable: host("Pressable"),
    StyleSheet: {
      hairlineWidth: 0.5,
      create: <T,>(styles: T) => styles,
    },
  };
});
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    surfaceCard: "#1C1C1E",
    statusAttentionRing: "#FF453A60",
    accent: "#8B93FF",
    fillRegular: "#2C2C2E",
    fg: "#FFFFFF",
    fgSubtle: "#777777",
    line: "#545458",
    lineHair: "#333333",
  }),
}));
vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    createElement(name, props, props.children as never);
  return {
    Callout: host("Callout"),
    Icon: host("Icon"),
    InitialTile: host("InitialTile"),
    Menu: (props: Record<string, unknown>) => createElement("Menu", props, props.children as never),
  };
});

import {
  WorkspaceInboxDoneRows,
  WorkspaceInboxNeedsYouCards,
  type WorkspaceInboxHandlers,
} from "./inbox-workspace-rows.tsx";

function allText(root: ReturnType<typeof createRoot>): string {
  return root.container
    .queryAll((node) => node.type === "Text")
    .map((node) => node.children.map((child) => (typeof child === "string" ? child : "")).join(""))
    .join(" ");
}

function byTestId(root: ReturnType<typeof createRoot>, id: string) {
  const node = root.container.queryAll((candidate) => candidate.props.testID === id)[0];
  if (!node) throw new Error(`Missing testID=${id}`);
  return node;
}

function makeHandlers(): WorkspaceInboxHandlers {
  return {
    now: 10 * 60_000,
    onOpenInvitation: vi.fn(),
    onAcceptInvitation: vi.fn().mockResolvedValue(undefined),
    onDeclineInvitation: vi.fn().mockResolvedValue(undefined),
    onApproveAccessRequest: vi.fn().mockResolvedValue(undefined),
    onDeclineAccessRequest: vi.fn().mockResolvedValue(undefined),
    onAcceptTransfer: vi.fn().mockResolvedValue(undefined),
    onDeclineTransfer: vi.fn().mockResolvedValue(undefined),
    onMarkNotificationRead: vi.fn(),
    onOpenRemoved: vi.fn(),
  };
}

describe("IOSInbox Workspace items (workspaceItems=true)", () => {
  it("renders invitation (Join/Decline) and access request (role + Approve/Decline) cards", async () => {
    const handlers = makeHandlers();
    const items: WorkspaceInboxItem[] = [
      {
        kind: "invitation",
        id: "inv-1",
        workspace: { id: "sp-1", name: "Payments", color: "tile-1" },
        inviterName: "Leen",
        role: "member",
        canJoin: true,
        createdAt: 8 * 60_000,
        expiresAt: 100 * 60_000,
      },
      {
        kind: "access_request",
        id: "req-1",
        workspace: { id: "sp-2", name: "Design Crit", color: "tile-3" },
        requester: { accountId: "acc-ken", name: "Ken", email: "ken@example.com" },
        message: null,
        createdAt: 1 * 60_000,
      },
    ];

    const root = createRoot();
    act(() => {
      root.render(<WorkspaceInboxNeedsYouCards items={items} handlers={handlers} />);
    });

    const text = allText(root);
    expect(text).toContain("Leen invited you to Payments");
    expect(text).toContain("Workspace invitation · Member");
    expect(text).toContain("Join");
    expect(text).toContain("Ken asked to join Design Crit");
    expect(text).toContain("Access request");
    expect(text).toContain("Member");
    expect(text).toContain("Approve");
    expect(text).toContain("Decline");

    // Select Guest on the access request role menu and tap Approve.
    await act(async () => {
      (byTestId(root, "inbox-workspace-role-req-1").props.onSelect as (role: string) => void)(
        "guest",
      );
    });
    expect(allText(root)).toContain("Guest");

    await act(async () => {
      (byTestId(root, "inbox-workspace-approve-req-1").props.onPress as () => void)();
    });
    expect(handlers.onApproveAccessRequest).toHaveBeenCalledWith(items[1], "guest");

    // Tap Join on invitation.
    await act(async () => {
      (byTestId(root, "inbox-workspace-join-inv-1").props.onPress as () => void)();
    });
    expect(handlers.onAcceptInvitation).toHaveBeenCalledWith(items[0]);
    act(() => root.unmount());
  });

  it("opens the invitation instead of offering an upgrade for over-quota invitations", async () => {
    const handlers = makeHandlers();
    const item: WorkspaceInboxItem = {
      kind: "invitation",
      id: "inv-quota",
      workspace: { id: "sp-1", name: "Payments", color: "tile-1" },
      inviterName: "Leen",
      role: "member",
      canJoin: false,
      createdAt: 8 * 60_000,
      expiresAt: 100 * 60_000,
    };

    const root = createRoot();
    act(() => {
      root.render(<WorkspaceInboxNeedsYouCards items={[item]} handlers={handlers} />);
    });
    expect(allText(root)).not.toContain("Upgrade");
    expect(allText(root)).toContain("View invitation");

    await act(async () => {
      (byTestId(root, "inbox-workspace-join-inv-quota").props.onPress as () => void)();
    });
    expect(handlers.onOpenInvitation).toHaveBeenCalledWith(item);
    expect(handlers.onAcceptInvitation).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it("explains why an ownership transfer cannot be accepted on Free and keeps Decline", async () => {
    const handlers = makeHandlers();
    const item: WorkspaceInboxItem = {
      kind: "ownership_transfer",
      id: "transfer-1",
      workspace: { id: "sp-1", name: "Payments", color: "tile-1" },
      fromName: "Leen",
      canOwn: false,
      ownedWorkspaceCount: 1,
      createdAt: 8 * 60_000,
    };
    const root = createRoot();
    act(() => {
      root.render(<WorkspaceInboxNeedsYouCards items={[item]} handlers={handlers} />);
    });
    expect(allText(root)).not.toContain("Upgrade");
    expect(
      root.container.queryAll(
        (node) => node.props.testID === "inbox-workspace-accept-transfer-transfer-1",
      ),
    ).toHaveLength(0);
    expect(byTestId(root, "inbox-workspace-limit-transfer-1").props.children).toBe(
      "You already own a Workspace, and Free includes one. You can't buy a plan yet, so you can't accept this one.",
    );

    await act(async () => {
      (byTestId(root, "inbox-workspace-decline-transfer-1").props.onPress as () => void)();
    });
    expect(handlers.onDeclineTransfer).toHaveBeenCalledWith(item);
    act(() => root.unmount());
  });

  it("renders removed_from_workspace in Done, marks read and opens removed state on tap", () => {
    const handlers = makeHandlers();
    const notifications: AccountNotification[] = [
      {
        id: "notif-1",
        kind: "removed_from_workspace",
        workspace: { id: "sp-1", name: "Payments", color: "tile-1" },
        createdAt: 9 * 60_000,
      },
    ];
    const root = createRoot();
    act(() => {
      root.render(<WorkspaceInboxDoneRows notifications={notifications} handlers={handlers} />);
    });
    expect(allText(root)).toContain("You were removed from Payments");

    act(() => {
      (byTestId(root, "inbox-workspace-notification-notif-1").props.onPress as () => void)();
    });
    expect(handlers.onMarkNotificationRead).toHaveBeenCalledWith(notifications[0]);
    expect(handlers.onOpenRemoved).toHaveBeenCalledWith("Payments");
    act(() => root.unmount());
  });
});
