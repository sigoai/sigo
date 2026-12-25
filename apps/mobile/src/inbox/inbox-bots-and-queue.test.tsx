import type { BotTaskInboxEntry } from "@sigo/bots/contract";
import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import type { CardReplyOutcome } from "./card-reply.ts";

vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) => createElement(name, props);
  return {
    Platform: { OS: "ios", Version: 18 },
    View: host("View"),
    Text: host("Text"),
    Pressable: host("Pressable"),
    ScrollView: host("ScrollView"),
    TextInput: host("TextInput"),
    Modal: host("Modal"),
    ActivityIndicator: host("ActivityIndicator"),
    StyleSheet: {
      hairlineWidth: 0.5,
      create: <T,>(styles: T) => styles,
    },
  };
});
vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  const { BotAvatar } = await import("../ui/primitives/bot-avatar/BotAvatar.tsx");
  const { BotDecisionCard } = await import("../ui/patterns/bot-decision-card/BotDecisionCard.tsx");
  const { Button } = await import("../ui/primitives/button/Button.tsx");
  const { RequestCard } = await import("../ui/patterns/request-card/RequestCard.tsx");
  const { initialTileTone } = await import("@sigo/design-tokens");
  const host = (name: string) => (props: Record<string, unknown>) =>
    createElement(name, props, props.children as never);
  return {
    BotAvatar,
    BotDecisionCard,
    Button,
    RequestCard,
    initialTileTone,
    Icon: host("Icon"),
    GlassIconButton: host("GlassIconButton"),
    SwipeActions: host("SwipeActions"),
    Callout: host("Callout"),
    LoadingPanel: host("LoadingPanel"),
    ListSectionHeader: host("ListSectionHeader"),
    StatusDot: host("StatusDot"),
    InitialTile: host("InitialTile"),
    Tag: host("Tag"),
  };
});
// RequestCard draws a permission request's tool row, whose status colour comes from the animated StatusBadge module.
vi.mock("../ui/primitives/status-badge/StatusBadge.tsx", () => ({
  statusColor: () => "fgMuted",
}));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("react-native-safe-area-context", async () => {
  const { createElement } = await import("react");
  return {
    SafeAreaView: (props: Record<string, unknown>) => createElement("SafeAreaView", props),
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  };
});
vi.mock("react-native-svg", async () => {
  const { createElement } = await import("react");
  return {
    default: (props: Record<string, unknown>) => createElement("Svg", props),
    Path: (props: Record<string, unknown>) => createElement("Path", props),
  };
});
vi.mock("@expo/dom-webview", async () => {
  const { createElement } = await import("react");
  return {
    DomWebView: (props: Record<string, unknown>) => createElement("DomWebView", props),
  };
});
vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone", kind: "phone" }),
}));
vi.mock("../platform/theme/themeState.ts", () => ({
  useMobilePlatform: () => "ios",
  useResolvedTheme: () => "dark",
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    surfaceCanvas: "#000",
    surfaceGrouped: "#000",
    surfaceCard: "#1C1C1E",
    surfaceCardDim: "#1A1A20",
    lineHair: "#333",
    fg: "#FFF",
    fgMuted: "#AAA",
    fgSubtle: "#777",
    fgDisabled: "#555",
    fgOnPrimary: "#000",
    accent: "#8B93FF",
    fillKey: "#2C2C2E",
    fillStrong: "#333",
    statusAttention: "#FF453A",
    statusAttentionRing: "#FF453A60",
    statusDone: "#30D158",
    danger: "#FF453A",
    fgBot1: "#B39DFF",
    fgBot2: "#4FD1C5",
    fgBot3: "#F472B6",
    fgBot4: "#B5C46A",
    fgBot5: "#AEB6C4",
  }),
}));
vi.mock("../ui/primitives/icon/Icon.tsx", async () => {
  const { createElement } = await import("react");
  return { Icon: (props: Record<string, unknown>) => createElement("Icon", props) };
});
vi.mock("../ui/infra/swipe-actions/SwipeActions.tsx", async () => {
  const { createElement } = await import("react");
  return {
    SwipeActions: (props: Record<string, unknown>) =>
      createElement("SwipeActions", props, props.children as never),
  };
});
vi.mock("../ui/primitives/glass-icon-button/GlassIconButton.tsx", async () => {
  const { createElement } = await import("react");
  return {
    GlassIconButton: (props: Record<string, unknown>) => createElement("GlassIconButton", props),
  };
});

const { BotInboxSections } = await import("./inbox-bot-rows.tsx");
const { barItem, headerSubviews, stackItemHeader } = await import("../page-header/testing.ts");
const { MobileQueueScreen } = await import("./mobile-queue-screen.tsx");

function byTestId(root: ReturnType<typeof createRoot>, id: string) {
  const node = root.container.queryAll((candidate) => candidate.props.testID === id)[0];
  if (!node) throw new Error(`Missing testID=${id}`);
  return node;
}

const questionEntry: BotTaskInboxEntry = {
  kind: "bot_task",
  environmentId: "env-1",
  botId: "bot-iris",
  botName: "Iris",
  botAvatar: { seed: 1, tone: 1 },
  taskId: "task-q",
  taskNumber: 41,
  title: "Safari payment button",
  status: "needs_you",
  inboxGroup: "attention",
  unread: true,
  since: 1000,
  updatedAt: 1000,
  pendingCard: {
    id: "card-q",
    botId: "bot-iris",
    taskId: "task-q",
    taskNumber: 41,
    kind: "question",
    status: "pending",
    version: 1,
    createdAt: 1000,
    updatedAt: 1000,
    payload: {
      title: "Safari payment button",
      prompt: "Also fix Chrome payment failure?",
      options: [
        { key: "1", label: "Fix together" },
        { key: "2", label: "Ignore for now" },
      ],
    },
  },
};

const guardrailEntry: BotTaskInboxEntry = {
  kind: "bot_task",
  environmentId: "env-1",
  botId: "bot-iris",
  botName: "Iris",
  botAvatar: { seed: 1, tone: 1 },
  taskId: "task-g",
  taskNumber: 43,
  title: "Add index to orders table",
  status: "needs_you",
  inboxGroup: "attention",
  unread: true,
  since: 1000,
  updatedAt: 1000,
  pendingCard: {
    id: "card-g",
    botId: "bot-iris",
    taskId: "task-g",
    taskNumber: 43,
    kind: "guardrail",
    status: "pending",
    version: 1,
    createdAt: 1000,
    updatedAt: 1000,
    payload: {
      title: "Add index to orders table",
      ruleId: "prod_db",
      ruleLabel: "Production writes need your approval",
      actionCommand: 'psql "$PROD_DATABASE_URL" -f migration.sql',
    },
  },
};

const deliveryEntry: BotTaskInboxEntry = {
  kind: "bot_task",
  environmentId: "env-1",
  botId: "bot-iris",
  botName: "Iris",
  botAvatar: { seed: 1, tone: 1 },
  taskId: "task-d",
  taskNumber: 42,
  title: "Fix Safari payment button",
  status: "needs_you",
  inboxGroup: "attention",
  unread: true,
  since: 1000,
  updatedAt: 1000,
  pendingCard: {
    id: "card-d",
    botId: "bot-iris",
    taskId: "task-d",
    taskNumber: 42,
    kind: "delivery",
    status: "pending",
    version: 1,
    createdAt: 1000,
    updatedAt: 1000,
    payload: {
      title: "Fix Safari payment button",
      summary: ["Fixed Safari click handler"],
      criteria: [{ id: "c1", text: "Button responds", status: "verified" }],
      checks: ["CI passed"],
    },
  },
};

describe("Mobile Inbox Bot task cards (Decision 0053)", () => {
  it("exposes inline quick option buttons on Question cards and ONLY View (zero approve/swipe-to-approve) on Guardrail & Delivery cards", async () => {
    const onAnswerQuestion = vi.fn(async () => ({ ok: true }));
    const onViewCard = vi.fn();
    const root = createRoot();
    act(() =>
      root.render(
        <BotInboxSections
          entries={[questionEntry, guardrailEntry, deliveryEntry]}
          handlers={{
            now: 2000,
            mutedBotKeys: new Set(),
            onOpenBot: vi.fn(),
            onViewCard,
            onAnswerQuestion,
            onToggleMuteBot: vi.fn(),
          }}
        />,
      ),
    );

    // Question card has inline quick options and answers directly.
    await act(async () => {
      await byTestId(root, "inbox-bot-option-task-q-1").props.onPress();
    });
    expect(onAnswerQuestion).toHaveBeenCalledWith(questionEntry, {
      kind: "option",
      optionKey: "1",
      label: "Fix together",
    });

    // Guardrail and Delivery cards show ONLY "View" (no inline Approve button, and swipe has ONLY harmless mute).
    expect(byTestId(root, "inbox-bot-view-task-g")).toBeDefined();
    expect(byTestId(root, "inbox-bot-view-task-d")).toBeDefined();
    expect(
      root.container.queryAll((n) => n.props.testID === "inbox-bot-options-task-g"),
    ).toHaveLength(0);
    expect(
      root.container.queryAll((n) => n.props.testID === "inbox-bot-options-task-d"),
    ).toHaveLength(0);

    const gSwipe = byTestId(root, "inbox-bot-swipe-task-g");
    expect((gSwipe.props.actions as Array<{ key: string }>).map((a) => a.key)).toEqual(["mute"]);

    act(() => byTestId(root, "inbox-bot-view-task-g").props.onPress());
    expect(onViewCard).toHaveBeenCalledWith(guardrailEntry);
    act(() => root.unmount());
  });
});

function skipItem(root: ReturnType<typeof createRoot>) {
  return barItem(stackItemHeader(root.container), "Skip");
}

describe("MobileQueueScreen (IOSQueue)", () => {
  it("pins One by one under a native standard bar with an Inbox back item, progress, and Skip", () => {
    const onClose = vi.fn();
    const root = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      root.render(
        <MobileQueueScreen
          visible
          service={new URL("https://relay.example")}
          botTasks={[questionEntry, guardrailEntry]}
          terminalEntries={[]}
          now={2000}
          onClose={onClose}
          onAnswerBotCard={vi.fn(async () => ({ ok: true }))}
          onOpenTerminal={vi.fn()}
        />,
      ),
    );
    const header = stackItemHeader(root.container);
    expect(header).toMatchObject({ hidden: false, title: "One by one", largeTitle: false });
    const back = barItem(header, "Back to Inbox");
    expect(back).toMatchObject({ type: "button", title: "Inbox" });
    expect(header.headerLeftBarButtonItems).toEqual([back]);
    act(() => back?.type === "button" && back.onPress());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(skipItem(root)).toMatchObject({ type: "button", title: "Skip" });

    // Title and progress dots live in the bar's title view, not in the scrolling content.
    const titleView = headerSubviews(header, "ScreenStackHeaderCenterView")[0];
    const title = createRoot({ textComponentTypes: ["Text"] });
    act(() => title.render((titleView?.props as { children: never }).children));
    expect(byTestId(title, "queue-progress")).toBeDefined();
    act(() => title.unmount());
    expect(root.container.queryAll((node) => node.props.testID === "queue-progress")).toHaveLength(
      0,
    );
    expect(
      root.container.queryAll((node) => node.props.testID === "queue-exit-button"),
    ).toHaveLength(0);
    act(() => root.unmount());
  });

  it("drops Skip when one request remains", () => {
    const root = createRoot();
    act(() =>
      root.render(
        <MobileQueueScreen
          visible
          service={new URL("https://relay.example")}
          botTasks={[questionEntry]}
          terminalEntries={[]}
          now={2000}
          onClose={vi.fn()}
          onAnswerBotCard={vi.fn(async () => ({ ok: true }))}
          onOpenTerminal={vi.fn()}
        />,
      ),
    );
    expect(skipItem(root)).toBeUndefined();
    act(() => root.unmount());
  });

  it("steps through Bot tasks sequentially, supports Skip, and finishes with All done", async () => {
    const onAnswerBotCard = vi.fn(async () => ({ ok: true }));
    const root = createRoot();
    act(() =>
      root.render(
        <MobileQueueScreen
          visible
          service={new URL("https://relay.example")}
          botTasks={[questionEntry, guardrailEntry]}
          terminalEntries={[]}
          now={2000}
          onClose={vi.fn()}
          onAnswerBotCard={onAnswerBotCard}
          onOpenTerminal={vi.fn()}
        />,
      ),
    );

    // Starts on first item (task-q); Skip moves to task-g.
    expect(byTestId(root, "queue-bot-item-task-q")).toBeDefined();
    act(() => {
      const skip = skipItem(root);
      if (skip?.type === "button") skip.onPress();
    });
    expect(byTestId(root, "queue-bot-item-task-g")).toBeDefined();

    // Explicit approval on Guardrail advances back to task-q.
    await act(async () => {
      await byTestId(root, "bot-decision-card-card-g-approve").props.onPress();
    });
    expect(onAnswerBotCard).toHaveBeenCalledWith(guardrailEntry, {
      decision: "approve",
      fullTextOpened: true,
    });
    expect(byTestId(root, "queue-bot-item-task-q")).toBeDefined();

    // Answering final item transitions to All done.
    await act(async () => {
      await byTestId(root, "bot-decision-card-card-q-option-1").props.onPress();
    });
    expect(byTestId(root, "queue-done-panel")).toBeDefined();
    act(() => root.unmount());
  });

  it("renders agy permission command and all numbered options in Mobile Queue and sends chosen key (SIGO-1036)", async () => {
    const onTerminalKey = vi.fn(async (): Promise<CardReplyOutcome> => ({ kind: "sent" }));
    const agyEntry = {
      reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t-agy" },
      createdAt: 1000,
      group: "attention" as const,
      state: "needs_you" as const,
      title: "Antigravity",
      agent: "antigravity",
      kind: "permission",
      message: "Run this command?",
      progress: null,
      since: 1500,
      turn: 2,
      parent: null,
      cwd: "/work/sigo",
      request: {
        reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t-agy" },
        createdAt: 1000,
        turn: 2,
        blockedAt: 1500,
      },
      mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
      permission: {
        question: "Run this command?",
        command: "touch probe.txt",
        options: [
          { key: "1", text: "Yes, run command" },
          {
            key: "2",
            text: "Yes, and always allow in this conversation for commands that start with 'touch'",
          },
          {
            key: "3",
            text: "Yes, and always allow for commands that start with 'touch' (Persist to settings.json)",
          },
          { key: "4", text: "No, cancel" },
        ],
        escape: "Cancel",
      },
    };
    const root = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      root.render(
        <MobileQueueScreen
          visible
          service={new URL("https://relay.example")}
          botTasks={[]}
          terminalEntries={[agyEntry]}
          now={2000}
          onClose={vi.fn()}
          onAnswerBotCard={vi.fn(async () => ({ ok: true }))}
          onOpenTerminal={vi.fn()}
          onTerminalKey={onTerminalKey}
        />,
      ),
    );

    const renderedText = root.container
      .queryAll((node) => node.type === "Text")
      .map((node) => {
        const value = node.props.children;
        return Array.isArray(value) ? value.join("") : String(value ?? "");
      })
      .join(" ");
    expect(renderedText).toContain("Run this command?");
    expect(renderedText).toContain("touch probe.txt");
    expect(renderedText).toContain("Yes, run command");
    expect(renderedText).toContain("No, cancel");
    expect(byTestId(root, "request-card-option-1")).toBeDefined();
    expect(byTestId(root, "request-card-option-2")).toBeDefined();
    expect(byTestId(root, "request-card-option-3")).toBeDefined();
    expect(byTestId(root, "request-card-option-4")).toBeDefined();
    expect(byTestId(root, "request-card-option-esc")).toBeDefined();

    await act(async () => {
      await byTestId(root, "request-card-option-2").props.onPress();
    });
    expect(onTerminalKey).toHaveBeenCalledWith(agyEntry, "2");
    expect(byTestId(root, "queue-done-panel")).toBeDefined();
    act(() => root.unmount());
  });

  const waiting = (terminalId: string, answerable = true) => {
    const reference = { environmentId: "env-1", coreId: "core-1", terminalId };
    return {
      reference,
      createdAt: 1000,
      group: "attention" as const,
      state: "needs_you" as const,
      title: terminalId,
      agent: "codex",
      kind: "permission",
      message: "Run this command?",
      progress: null,
      since: 1500,
      turn: 2,
      parent: null,
      cwd: "/work/sigo",
      request: answerable ? { reference, createdAt: 1000, turn: 2, blockedAt: 1500 } : null,
      mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
      ...(answerable && {
        permission: {
          question: "Run this command?",
          options: [{ key: "1", text: "Yes" }],
          escape: "Cancel",
        },
      }),
    };
  };
  const renderQueue = (overrides: Partial<Parameters<typeof MobileQueueScreen>[0]>) => {
    const root = createRoot({ textComponentTypes: ["Text", "Callout"] });
    act(() =>
      root.render(
        <MobileQueueScreen
          visible
          service={new URL("https://relay.example")}
          botTasks={[]}
          terminalEntries={[]}
          now={2000}
          onClose={vi.fn()}
          onAnswerBotCard={vi.fn(async () => ({ ok: true }))}
          onOpenTerminal={vi.fn()}
          {...overrides}
        />,
      ),
    );
    return root;
  };

  it("keeps a terminal request in the queue and says why when its key was not delivered", async () => {
    const outcomes: CardReplyOutcome[] = [
      { kind: "failed" },
      { kind: "unconfirmed" },
      { kind: "refused" },
      { kind: "forbidden" },
      { kind: "stale", stale: { status: "handled" } as never },
    ];
    const copies = [
      "Could not reach this computer. Nothing was sent.",
      "Could not confirm delivery. Open the terminal to check before retrying.",
      "Not sent: access revoked. Return to Spaces and reopen this computer.",
      "This device can view this terminal but not type into it.",
      "Reply was not sent.",
    ];
    const onTerminalKey = vi.fn(async () => outcomes.shift() ?? { kind: "failed" as const });
    const root = renderQueue({ terminalEntries: [waiting("t-1")], onTerminalKey });
    for (const copy of copies) {
      await act(async () => byTestId(root, "request-card-option-esc").props.onPress());
      expect(String(byTestId(root, "queue-notice").props.children)).toContain(copy);
      expect(byTestId(root, "queue-terminal-item-t-1")).toBeDefined();
    }
    // Esc goes out as the key, never as the text "esc".
    expect(onTerminalKey).toHaveBeenCalledWith(expect.anything(), "esc");
    act(() => root.unmount());
  });

  it("offers only the terminal for an entry that has no request to answer", () => {
    const root = renderQueue({
      terminalEntries: [waiting("t-error", false)],
      onTerminalKey: vi.fn(),
    });
    expect(root.container.queryAll((n) => n.props.testID === "request-card-key-1")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("moves on after a Bot reply, and stays with the reason when it was not sent", async () => {
    const onReplyBotCard = vi.fn(async (): Promise<void> => {
      throw new Error("Offline");
    });
    const root = renderQueue({ botTasks: [guardrailEntry], onReplyBotCard });
    const reply = async () => {
      act(() => byTestId(root, "bot-decision-card-card-g-reply").props.onPress());
      act(() =>
        byTestId(root, "bot-decision-card-card-g-compose-input").props.onChangeText("Wait"),
      );
      await act(async () =>
        byTestId(root, "bot-decision-card-card-g-compose-submit").props.onPress(),
      );
    };
    await reply();
    expect(byTestId(root, "queue-notice").props.children).toBe(
      "Could not confirm that your reply was sent. Check the chat before sending it again.",
    );
    expect(byTestId(root, "queue-bot-item-task-g")).toBeDefined();

    onReplyBotCard.mockResolvedValueOnce(undefined);
    await act(async () =>
      byTestId(root, "bot-decision-card-card-g-compose-submit").props.onPress(),
    );
    expect(byTestId(root, "queue-done-panel")).toBeDefined();
    act(() => root.unmount());
  });

  it("explains Skip only while there is another item, and promises no swipe", () => {
    const text = (root: ReturnType<typeof renderQueue>) =>
      root.container
        .queryAll((node) => node.type === "Text")
        .map((node) => String(node.props.children))
        .join(" ");
    const two = renderQueue({ terminalEntries: [waiting("t-1"), waiting("t-2")] });
    expect(text(two)).toContain(
      "Advances to the next after reply · Skip leaves this one for later",
    );
    expect(text(two)).not.toContain("swipe");
    act(() => two.unmount());
    const one = renderQueue({ terminalEntries: [waiting("t-1")] });
    expect(text(one)).not.toContain("Skip leaves");
    act(() => one.unmount());
  });
});
