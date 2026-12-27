import { AccountInboxStore } from "@sigo/environment/client";
import type { InboxEntry, TerminalInbox } from "@sigo/terminals/contract";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("./inbox-local-tasks.tsx", () => ({ InboxLocalTasks: "InboxLocalTasks" }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: "Text",
  View: "View",
}));

// InboxScreen hosts its native bar in PageStack (SIGO-658), which reads safe-area insets.
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    accent: "#4F57D9",
    fg: "#000000",
    fgMuted: "#666666",
    fgSubtle: "#888888",
    line: "#DDDDDD",
  }),
}));

vi.mock("../environment-api.ts", () => ({
  markInboxEntry: vi.fn(),
}));

vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: vi.fn(),
}));

vi.mock("../push-notifications.ts", () => ({
  registerPushAll: vi.fn(),
}));

vi.mock("./use-inbox-verification.ts", () => ({
  useVerification: () => ({
    verifying: false,
    notice: undefined,
    verify: vi.fn(),
    cancel: vi.fn(),
  }),
}));

// What a waiting terminal asks has its own tests (waiting-answer.test.tsx).
vi.mock("./waiting-answer.tsx", () => ({
  useWaitingChat: () => ({ request: undefined }),
  WaitingAnswer: "WaitingAnswer",
}));

vi.mock("./inbox-bot-rows.tsx", () => ({
  BotInboxSections: "BotInboxSections",
}));

vi.mock("./inbox-handoff.tsx", () => ({
  HandoffCard: "HandoffCard",
}));

vi.mock("./entry-menu.tsx", () => ({ EntryMenu: () => null }));
vi.mock("./quick-reply.tsx", () => ({
  QuickReply: "QuickReply",
}));

vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  const { unreadLabel, UnreadTitle } =
    await import("../ui/primitives/unread-title/UnreadTitle.tsx");
  return {
    useSheetWith: () => ({ controller: {}, subject: null, present: vi.fn() }),
    Button: ({ children, ...props }: { children?: ReactNode } & Record<string, unknown>) =>
      createElement("Button", props, children),
    Callout: "Callout",
    EmptyState: "EmptyState",
    Icon: "Icon",
    Inset: ({ children, ...props }: { children?: ReactNode } & Record<string, unknown>) =>
      createElement("Inset", props, children),
    ListSectionHeader: ({ label, count }: { label: string; count?: number }) =>
      createElement("Text", null, count === undefined ? label : `${label} ${count}`),
    SectionTitle: "SectionTitle",
    SkeletonList: "SkeletonList",
    InitialTile: "InitialTile",
    initialTileTone: () => 1,
    STATUS_LABEL: {
      attention: "Needs you",
      done: "Done",
      active: "In progress",
      idle: "Idle",
    },
    StatusDot: "StatusDot",
    SummaryCard: ({
      leading,
      title,
      status,
      tag,
      answer,
      ...props
    }: {
      leading?: ReactNode;
      title?: ReactNode;
      status?: ReactNode;
      tag?: ReactNode;
      answer?: ReactNode;
    } & Record<string, unknown>) =>
      createElement("SummaryCard", { ...props, status, tag }, leading, title, status, tag, answer),
    SwipeActions: ({ children, ...props }: { children?: ReactNode } & Record<string, unknown>) =>
      createElement("SwipeActions", props, children),
    Tag: ({ children, ...props }: { children?: ReactNode } & Record<string, unknown>) =>
      createElement("Tag", props, children),
    UnreadTitle,
    unreadLabel,
    useHomeTabBottomInset: () => 0,
    useListItemInsets: () => ({ horizontal: 16, nested: 32 }),
  };
});

import type { ComputerInbox } from "./account-inbox-feed.ts";
import { InboxScreen } from "./inbox-screen.tsx";

const NOW = Date.parse("2026-12-10T12:00:00Z");

function makeEntry(
  environmentId: string,
  address: string,
  over: Partial<InboxEntry> = {},
): InboxEntry {
  return {
    reference: { environmentId, coreId: "core-1", terminalId: address },
    createdAt: NOW - 600_000,
    group: "attention",
    state: "needs_you",
    title: "Metrics API",
    agent: "claude",
    kind: "permission",
    message: "Approve deployment script?",
    progress: null,
    since: NOW - 240_000,
    turn: 2,
    parent: null,
    cwd: "/srv/service-api",
    request: {
      reference: { environmentId, coreId: "core-1", terminalId: address },
      createdAt: NOW - 600_000,
      turn: 2,
      blockedAt: NOW - 240_000,
    },
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
    ...over,
  };
}

function makeFeed() {
  return new AccountInboxStore<TerminalInbox>(
    () => ({
      async *[Symbol.asyncIterator]() {
        // Static test feed.
      },
    }),
    () => undefined,
  );
}

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text", "Button", "Tag", "SectionTitle"] });
  act(() => renderer.render(node));
  return renderer;
}

function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

describe("InboxScreen offline state (IOSStateOffline)", () => {
  it("hides prompt body, status tag, attention highlight, unread bold, and live status dot on offline rows", () => {
    const onlineInbox: ComputerInbox = {
      computer: { id: "mac", name: "MacBook Pro", online: true },
      connected: true,
      refused: undefined,
      inbox: {
        entries: [
          makeEntry("mac", "t1", {
            title: "SIGO-13 wrap-up",
            cwd: "/Users/me/sigo",
            message: "Move to done?",
          }),
        ],
        fallback: null,
      },
    };
    const offlineInbox: ComputerInbox = {
      computer: {
        id: "vps",
        name: "vps-tokyo",
        online: false,
        lastSeenAt: new Date(NOW - 3 * 60_000),
      },
      connected: false,
      refused: undefined,
      inbox: {
        entries: [
          makeEntry("vps", "t2", {
            group: "attention",
            state: "needs_you",
            kind: "permission",
            title: "Metrics API",
            message: "Should not appear while offline",
            cwd: "service-api",
          }),
          makeEntry("vps", "t3", {
            group: "idle",
            state: "idle",
            kind: null,
            title: "Log rotation script",
            message: null,
            cwd: "ops-scripts",
            request: null,
          }),
        ],
        fallback: null,
      },
    };
    const openTerminal = vi.fn();
    const onRetry = vi.fn();

    const renderer = render(
      <InboxScreen
        service={new URL("https://api.sigo.sh")}
        inboxes={[onlineInbox, offlineInbox]}
        feed={makeFeed()}
        live
        onRetry={onRetry}
        openTerminal={openTerminal}
        showInSpaces={vi.fn()}
        onSettings={vi.fn()}
      />,
    );

    // Unreachable banner with Retry is rendered for the offline computer.
    const banner = renderer.container.queryAll(
      (element) => element.props.testID === "inbox-offline-vps",
    )[0];
    expect(banner).toBeDefined();
    expect(textOf(banner!)).toContain("vps-tokyo unreachable");
    expect(textOf(banner!)).toContain("Inbox updates automatically once reconnected.");

    // Offline section header and footer hint are rendered.
    const offlineGroup = renderer.container.queryAll(
      (element) => element.props.testID === "inbox-offline-group-vps",
    )[0];
    expect(offlineGroup).toBeDefined();
    expect(textOf(offlineGroup!)).toContain("vps-tokyo · last known state");
    expect(textOf(offlineGroup!)).toContain("Open the terminal and take action once reconnected.");

    // Online row retains prompt text, tag, attention highlight, unread bold, and live StatusDot.
    const onlineCard = renderer.container.queryAll(
      (element) => element.type === "SummaryCard" && element.props.testID === "inbox-entry-mac-t1",
    )[0]!;
    expect(onlineCard.props.attention).toBe(true);
    expect(onlineCard.props.request).toBe("Move to done?");
    expect(onlineCard.props.tag).not.toBeNull();
    expect(onlineCard.props.status).not.toBeNull();
    expect(onlineCard.props.disabled).toBe(false);

    // Offline attention row hides prompt text, tag, attention ring, unread bold, and live StatusDot,
    // shows status · folder · computer metadata, and stays non-clickable.
    const offlineCard = renderer.container.queryAll(
      (element) => element.type === "SummaryCard" && element.props.testID === "inbox-entry-vps-t2",
    )[0]!;
    expect(offlineCard.props.attention).toBe(false);
    expect(offlineCard.props.request).toBeNull();
    expect(offlineCard.props.tag).toBeNull();
    expect(offlineCard.props.status).toBeNull();
    expect(offlineCard.props.time).toBe("");
    expect(offlineCard.props.meta).toBe("Needs you · service-api · vps-tokyo");
    expect(offlineCard.props.disabled).toBe(true);
    expect(offlineCard.props.answer).toBeUndefined();
    expect(offlineCard.props.onLongPress).toBeUndefined();

    // Verify no StatusDot or Tag renders anywhere inside the offline group, and offline titles use muted weight (not unread bold).
    expect(offlineGroup!.queryAll((element) => element.type === "StatusDot")).toHaveLength(0);
    expect(offlineGroup!.queryAll((element) => element.type === "Tag")).toHaveLength(0);
    const offlineTitleNode = offlineCard.queryAll(
      (element) => element.type === "Text" && textOf(element) === "Metrics API",
    )[0];
    expect(offlineTitleNode?.props.className).toContain("text-fg-muted");
    expect(offlineTitleNode?.props.className).not.toContain("font-bold");

    // Pressing Retry calls onRetry for that computer; offline row never opens terminal.
    const retryButton = banner!.queryAll((element) => element.type === "Button")[0]!;
    act(() => (retryButton.props.onPress as () => void)());
    expect(onRetry).toHaveBeenCalledWith("vps");
    expect(openTerminal).not.toHaveBeenCalled();

    act(() => renderer.unmount());
  });
});
