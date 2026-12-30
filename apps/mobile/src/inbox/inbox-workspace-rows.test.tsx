import {
  workspaceInboxWaitingSchema,
  type AccountNotification,
  type WorkspaceInboxItem,
} from "@sigo/workspaces/contract";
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
    PersonMark: host("PersonMark"),
    Menu: (props: Record<string, unknown>) => createElement("Menu", props, props.children as never),
  };
});

import { taskWaiting } from "../workspaces/task-waiting.ts";
import {
  WorkspaceInboxDoneRows,
  WorkspaceInboxNeedsYouCards,
  WorkspaceWaitingRows,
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

it("opens each waiting Task at its own comment, oldest first across Workspaces", () => {
  const pay = { id: "pay", name: "Payments", color: "tile-1" };
  const design = { id: "design", name: "Design", color: "tile-2" };
  const mention = (workspace: typeof pay, key: string, since: number) => ({
    workspace,
    reason: "mention",
    subject: { kind: "task", id: key, key, title: "Check invoice" },
    commentId: `comment-${key}`,
    actorName: "Bea",
    via: null,
    excerpt: "@You Please check",
    at: since,
    since,
  });
  const groups = [
    workspaceInboxWaitingSchema.parse({
      workspace: pay,
      total: 2,
      items: [mention(pay, "PAY-1", 1), mention(pay, "PAY-2", 3)],
    }),
    workspaceInboxWaitingSchema.parse({
      workspace: design,
      total: 2,
      items: [
        mention(design, "DES-1", 2),
        {
          ...mention(design, "notes", 4),
          subject: { kind: "document", id: "notes", title: "Payment terms" },
        },
      ],
    }),
  ];
  const onOpen = vi.fn();
  const root = createRoot();
  const show = () =>
    act(() =>
      root.render(
        <WorkspaceWaitingRows
          waiting={taskWaiting(groups)}
          service={new URL("https://sigo.example")}
          now={10 * 60_000}
          onOpen={onOpen}
        />,
      ),
    );
  show();
  const text = allText(root);
  expect(text).toContain("Bea in PAY-1");
  // One line has no room for the title of the Task. It is still read out.
  expect(text).not.toContain("Check invoice");
  expect(
    root.container.queryAll((node) => node.type === "Pressable")[0]?.props.accessibilityLabel,
  ).toContain("Check invoice");
  expect(text).toContain("@You Please check");
  const buttons = root.container.queryAll((node) => node.type === "Pressable");
  for (const button of buttons) act(() => button.props.onPress());
  expect(onOpen.mock.calls.map(([target]) => target.commentId)).toEqual([
    "comment-PAY-1",
    "comment-DES-1",
    "comment-PAY-2",
    "comment-notes",
  ]);
  expect(onOpen).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceId: "design",
      taskId: null,
      documentId: "notes",
      commentId: "comment-notes",
      title: "Bea in Payment terms",
    }),
  );
  expect(onOpen).toHaveBeenCalledWith({
    service: "https://sigo.example",
    workspaceId: "design",
    taskId: "DES-1",
    reason: "mention",
    commentId: "comment-DES-1",
    title: "Bea in DES-1",
    message: "@You Please check",
  });
  groups.shift();
  show();
  expect(allText(root)).not.toContain("PAY-1");
  act(() => root.unmount());
});

it("opens an assignment from Needs you and removes it when it stops waiting", () => {
  const workspace = { id: "pay", name: "Payments", color: "tile-1" };
  const group = workspaceInboxWaitingSchema.parse({
    workspace,
    total: 1,
    items: [
      {
        workspace,
        reason: "assignment",
        subject: { kind: "task", id: "task", key: "PAY-1", title: "Pay suppliers" },
        actorName: "Bea",
        via: null,
        commentId: null,
        excerpt: "",
        since: 1,
        at: 1,
      },
    ],
  });
  const onOpen = vi.fn();
  const root = createRoot();
  const show = (groups: (typeof group)[]) =>
    act(() =>
      root.render(
        <WorkspaceWaitingRows
          waiting={taskWaiting(groups)}
          onOpen={onOpen}
          now={100_000}
          service={new URL("https://sigo.example")}
        />,
      ),
    );
  show([group]);
  expect(allText(root)).toContain("Bea gave you PAY-1");
  expect(allText(root)).toContain("Pay suppliers");
  act(() => root.container.queryAll((node) => node.type === "Pressable")[0]?.props.onPress());
  expect(onOpen).toHaveBeenCalledWith(
    expect.objectContaining({ taskId: "task", commentId: null, reason: "assignment" }),
  );
  show([]);
  expect(allText(root)).not.toContain("PAY-1");
  act(() => root.unmount());
});

it("identifies the Workspace and the full total when the first 50 are shown", () => {
  const workspace = { id: "pay", name: "Payments", color: "tile-1" };
  const group = workspaceInboxWaitingSchema.parse({
    workspace,
    total: 57,
    items: Array.from({ length: 50 }, (_, i) => ({
      workspace,
      reason: "mention",
      subject: { kind: "task", id: String(i), key: `PAY-${i}`, title: "Check invoice" },
      commentId: `comment-${i}`,
      actorName: "Bea",
      via: null,
      excerpt: "@You Please check",
      at: i,
      since: i,
    })),
  });
  const root = createRoot();
  const waiting = taskWaiting([group]);
  act(() =>
    root.render(
      <WorkspaceWaitingRows
        waiting={waiting}
        service={new URL("https://sigo.example")}
        now={10 * 60_000}
        onOpen={vi.fn()}
      />,
    ),
  );
  expect(waiting.count).toBe(57);
  expect(allText(root)).toContain("Payments: showing the oldest 50 of 57 waiting.");
  act(() => root.unmount());
});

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
