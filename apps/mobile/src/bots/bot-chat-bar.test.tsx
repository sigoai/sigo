import { createBotConversationStore } from "@sigo/bots/client";
import {
  BOT_CONVERSATION_STARTERS,
  DEFAULT_GUARDRAILS_SUMMARY,
  type BotConversationItem,
  type BotSummary,
} from "@sigo/bots/contract";
import {
  act,
  createElement,
  useImperativeHandle,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

import { headerSubviews, stackItemHeader } from "../page-header/testing.ts";
import { botDrafts } from "../terminal-drafts.ts";
import { noLocalTasks } from "../test/no-local-tasks.ts";
import type { BotConversationActions } from "./use-bot-conversation.ts";

vi.mock("react-native-reanimated", async () => {
  const { createElement } = await import("react");
  return {
    default: { View: (props: Record<string, unknown>) => createElement("Animated.View", props) },
    css: { keyframes: (frames: unknown) => frames },
    cubicBezier: () => undefined,
    Easing: { bezier: () => undefined, linear: undefined },
    FadeOut: { duration: () => undefined },
    useAnimatedStyle: () => ({}),
    useReducedMotion: () => false,
  };
});
vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) => createElement(name, props);
  return {
    Platform: { OS: "ios", Version: 18 },
    AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    AccessibilityInfo: { announceForAccessibility: vi.fn() },
    Linking: { openURL: vi.fn(async () => undefined) },
    View: host("View"),
    Text: host("Text"),
    Pressable: host("Pressable"),
    ScrollView: host("ScrollView"),
    TextInput: host("TextInput"),
    Modal: host("Modal"),
    KeyboardAvoidingView: host("KeyboardAvoidingView"),
    ActivityIndicator: host("ActivityIndicator"),
    StyleSheet: {
      absoluteFill: {},
      hairlineWidth: 0.5,
      create: <T,>(styles: T) => styles,
    },
  };
});
const scrollToEnd = vi.hoisted(() => vi.fn());
vi.mock("../ui/infra/flash-list/FlashList.ts", () => ({
  FlashList: ({
    data,
    ListHeaderComponent,
    ListFooterComponent,
    renderItem,
    ref,
    ...props
  }: {
    data: readonly BotConversationItem[];
    ListHeaderComponent: ReactNode;
    ListFooterComponent: ReactNode;
    renderItem: (info: { item: BotConversationItem }) => ReactNode;
    ref: Ref<{ scrollToEnd: typeof scrollToEnd }>;
  }) => {
    useImperativeHandle(ref, () => ({ scrollToEnd }), []);
    return createElement(
      "FlashList",
      props,
      ListHeaderComponent,
      data.map((item) => createElement("Cell", { key: item.id }, renderItem({ item }))),
      ListFooterComponent,
    );
  },
}));
vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  const { BotAvatar } = await import("../ui/primitives/bot-avatar/BotAvatar.tsx");
  const { BotDecisionCard } = await import("../ui/patterns/bot-decision-card/BotDecisionCard.tsx");
  const { Button } = await import("../ui/primitives/button/Button.tsx");
  const { Input } = await import("../ui/primitives/input/Input.tsx");
  const { useSheet } = await import("../ui/infra/sheet/useSheet.ts");
  const host = (name: string) => (props: Record<string, unknown>) =>
    createElement(name, props, props.children as never);
  return {
    BotAvatar,
    BotDecisionCard,
    Button,
    Input,
    useSheet,
    Icon: host("Icon"),
    Chip: host("Chip"),
    GlassIconButton: host("GlassIconButton"),
    SwipeActions: host("SwipeActions"),
    Callout: host("Callout"),
    EmptyState: host("EmptyState"),
    LoadingPanel: host("LoadingPanel"),
    SkeletonBlocks: host("SkeletonBlocks"),
    WorkingText: host("WorkingText"),
    Segmented: host("Segmented"),
    Sheet: host("Sheet"),
    SheetHeader: host("SheetHeader"),
    SheetScrollView: host("SheetScrollView"),
    StatusDot: host("StatusDot"),
    Toggle: host("Toggle"),
    useHomeTabBottomInset: () => 0,
  };
});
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
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "00000000-0000-4000-8000-000000000001" }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => undefined),
}));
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
    surfaceModal: "#1C1C1E",
    surfaceSidebar: "#111113",
    surfaceGlass: "#222",
    lineGlass: "#444",
    lineHair: "#333",
    fg: "#FFF",
    fgMuted: "#AAA",
    fgSubtle: "#777",
    fgDisabled: "#555",
    fgOnPrimary: "#000",
    fgOnAccent: "#000",
    accent: "#8B93FF",
    accentDim: "#8B93FF20",
    fillKey: "#2C2C2E",
    fillPrimary: "#FFF",
    fillStrong: "#333",
    fillRegular: "#222",
    fillSelected: "#FFFFFF1A",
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
vi.mock("../ui/patterns/home-tab-bar/homeTabContext.ts", () => ({
  useHomeTabBottomInset: () => 0,
}));

const mockConvState = vi.hoisted(() => ({
  current: undefined as unknown as Omit<BotConversationActions, "liveConversation">,
}));
vi.mock("./use-discovery-refresh.ts", () => ({
  useDiscoveryRefreshOnForeground: () => undefined,
}));
vi.mock("./connectors/connectors-sheet.tsx", () => ({ ConnectorsRow: () => null }));
vi.mock("./connectors/use-connector-cards.tsx", () => ({
  useConnectorCards: () => ({ render: () => null, sheet: null }),
}));
vi.mock("./bot-model-section.tsx", async () => {
  const { createElement } = await import("react");
  return {
    BotModelSection: (props: Record<string, unknown>) => createElement("BotModelSection", props),
    useCodingPlanSignIn: () => ({ pending: false, start: vi.fn() }),
  };
});
const mockLiveConversation = createBotConversationStore("iris");
vi.mock("./bot-lend-cards.tsx", () => ({ BotLendCards: () => null }));
vi.mock("./use-bot-conversation.ts", () => ({
  useBotConversation: () => ({ ...mockConvState.current, liveConversation: mockLiveConversation }),
}));

const { BotChatScreen } = await import("./bot-chat-screen.tsx");
const { MobileScreenStack } = await import("../mobile-stack.tsx");

afterEach(() => {
  botDrafts.clearAll();
  mockLiveConversation.reset();
});

function byTestId(root: ReturnType<typeof createRoot>, id: string) {
  const node = root.container.queryAll((candidate) => candidate.props.testID === id)[0];
  if (!node) throw new Error(`Missing testID=${id}`);
  return node;
}

function sampleBot(id: string, overrides: Partial<BotSummary> = {}): BotSummary {
  return {
    id,
    ownerConversationId: id,
    environmentId: "env-mac",
    name: id === "iris" ? "Iris" : "PR acceptance",
    preset: "issue-to-pr",
    avatar: { seed: 1, tone: 1 },
    responsibility: "Ship fixes",
    runtime: "local",
    agentDriver: "claude-code",
    status: "active",
    createdAt: 1000,
    updatedAt: 2000,
    lastActivityAt: 2000,
    lastMessagePreview: "#43 guardrail awaiting your approval",
    lastMessageSeq: 4,
    readSeq: 4,
    unread: false,
    needsYouCount: 2,
    inProgressCount: 1,
    pausedAt: null,
    soulUpdatedAt: 1000,
    soulUpdatedBy: "user",
    memoryUpdatedAt: 1000,
    memoryUpdatedBy: "user",
    memoryNoteCount: 2,
    autonomyLevel: "answer_for_me",
    guardrails: [],
    ...overrides,
  };
}

describe("BotChatScreen (IOSBotChat)", () => {
  it("publishes the Bot name capsule into the pinned native bar behind the system back button and preserves unsent drafts across remounts", () => {
    const bot = sampleBot("iris", { runtime: "cloud" });
    mockConvState.current = {
      state: {
        bot,
        items: [],
        documents: [],
        outsideConversations: [],
        decisionCards: [],
        activeTurn: null,
        deleted: false,
      },
      loading: false,
      failure: null,
      retry: vi.fn(),
      sending: false,
      stopping: false,
      stopTurn: vi.fn(async () => undefined),
      localTasks: noLocalTasks(),
      answeringCardId: null,
      previewBusy: false,
      sendMessage: vi.fn(async () => undefined),
      answerCard: vi.fn(),
      replyCard: vi.fn(),
      freshStart: { pending: false, problem: null, waiting: false, reset: vi.fn(), start: vi.fn() },
      updateBotAction: vi.fn(),
      updatePolicy: vi.fn(),
      saveDocument: vi.fn(),
      removeBot: vi.fn(),
      openPreview: vi.fn(),
    };

    const service = new URL("https://relay.example");
    const first = createRoot();
    // Pushed on the narrow native stack from Inbox: the system back button (titled by the hidden Inbox root header)
    // replaces the in-content back button, and the page publishes its Bot name capsule into the pinned bar.
    act(() =>
      first.render(
        <MobileScreenStack
          root={null}
          rootTitle="Inbox"
          rootSafeArea={false}
          screens={[
            {
              key: "bot-iris",
              header: { title: "Bot" },
              content: (
                <BotChatScreen
                  service={service}
                  environmentId="env-cloud"
                  environmentName="Cloud"
                  online
                  botId="iris"
                  active
                  now={3000}
                  onOpenTerminal={vi.fn()}
                />
              ),
            },
          ]}
          onDismiss={vi.fn()}
        />,
      ),
    );
    expect(stackItemHeader(first.container, "root")).toEqual({ hidden: true, title: "Inbox" });
    const header = stackItemHeader(first.container, "bot-iris");
    expect(header).toMatchObject({ hidden: false, title: "Iris", largeTitle: false });
    expect(header.hideBackButton).toBeUndefined();
    expect(first.container.queryAll((n) => n.props.testID === "bot-chat-back")).toHaveLength(0);
    expect(byTestId(first, "bot-chat-timeline").props.contentInsetAdjustmentBehavior).toBe(
      "automatic",
    );
    const [titleView] = headerSubviews(header, "ScreenStackHeaderCenterView");
    const titleRoot = createRoot();
    act(() => titleRoot.render((titleView?.props as { children: ReactElement }).children));
    expect(byTestId(titleRoot, "bot-chat-name-capsule").props.accessibilityLabel).toBe("Iris home");
    act(() => titleRoot.unmount());

    // Type an unsent draft, unmount (e.g., narrow -> iPad split remount), and remount.
    act(() => byTestId(first, "bot-chat-input").props.onChangeText("Keep this bot draft"));
    expect(byTestId(first, "bot-chat-input").props.value).toBe("Keep this bot draft");
    act(() => first.unmount());

    const remounted = createRoot();
    act(() =>
      remounted.render(
        <BotChatScreen
          service={service}
          environmentId="env-cloud"
          environmentName="Cloud"
          online
          botId="iris"
          active
          tablet
          now={3000}
          onOpenTerminal={vi.fn()}
        />,
      ),
    );
    expect(byTestId(remounted, "bot-chat-input").props.value).toBe("Keep this bot draft");
    act(() => remounted.unmount());
  });

  it("leaves navigation out of a deleted Bot's page: the pinned native bar owns back (SIGO-664)", () => {
    mockConvState.current = {
      state: {
        bot: sampleBot("iris"),
        items: [],
        documents: [],
        outsideConversations: [],
        decisionCards: [],
        activeTurn: null,
        deleted: true,
      },
      loading: false,
      failure: {
        kind: "not_found",
        title: "Bot is no longer available",
        description: "This Bot could not be found on its Computer.",
        retryable: false,
      },
      retry: vi.fn(),
      sending: false,
      stopping: false,
      stopTurn: vi.fn(async () => undefined),
      localTasks: noLocalTasks(),
      answeringCardId: null,
      previewBusy: false,
      sendMessage: vi.fn(async () => undefined),
      answerCard: vi.fn(),
      replyCard: vi.fn(),
      freshStart: { pending: false, problem: null, waiting: false, reset: vi.fn(), start: vi.fn() },
      updateBotAction: vi.fn(),
      updatePolicy: vi.fn(),
      saveDocument: vi.fn(),
      removeBot: vi.fn(),
      openPreview: vi.fn(),
    };
    const root = createRoot();
    act(() =>
      root.render(
        <BotChatScreen
          service={new URL("https://relay.example")}
          environmentId="env-cloud"
          environmentName="Cloud"
          botId="iris"
          active
          now={3000}
          onOpenTerminal={vi.fn()}
        />,
      ),
    );
    expect(
      root.container.queryAll((n) => n.props.children === "Bot is no longer available"),
    ).not.toHaveLength(0);
    expect(root.container.queryAll((n) => typeof n.props.onPress === "function")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("shows firstMessage starters and guardrails for a newly created Bot, sends the tapped starter, opens settings via View, and hides starters after the first user message", async () => {
    const sendMessage = vi.fn(async () => undefined);
    const bot = sampleBot("nova", {
      name: "Nova",
      runtime: "local",
      needsYouCount: 0,
      inProgressCount: 0,
      guardrails: [
        {
          id: "merge_main",
          label: "Merging to main requires approval",
          description: "Stop before merging to main.",
          enabled: true,
          nonDelegable: true,
        },
      ],
    });
    const createdItems: readonly BotConversationItem[] = [
      {
        kind: "system_notice",
        id: "n-1",
        botId: "nova",
        conversationId: "nova",
        seq: 1,
        code: "created",
        text: "Just created · running on MacBook Pro",
        createdAt: 1000,
      },
      {
        kind: "assistant_message",
        id: "a-1",
        botId: "nova",
        conversationId: "nova",
        turnId: "t-open",
        seq: 2,
        parts: [
          {
            id: "reply",
            kind: "text",
            text: "I am Nova. What should I take on? Pick a starter, or just tell me in your own words.",
          },
        ],
        createdAt: 1000,
      },
    ];
    mockConvState.current = {
      state: {
        bot,
        items: createdItems,
        documents: [],
        outsideConversations: [],
        decisionCards: [],
        activeTurn: null,
        deleted: false,
      },
      loading: false,
      failure: null,
      retry: vi.fn(),
      sending: false,
      stopping: false,
      stopTurn: vi.fn(async () => undefined),
      localTasks: noLocalTasks(),
      answeringCardId: null,
      previewBusy: false,
      sendMessage,
      answerCard: vi.fn(),
      replyCard: vi.fn(),
      freshStart: {
        pending: false,
        problem: null,
        waiting: false,
        reset: vi.fn(),
        start: (onDone) => onDone(),
      },
      updateBotAction: vi.fn(),
      updatePolicy: vi.fn(),
      saveDocument: vi.fn(),
      removeBot: vi.fn(),
      openPreview: vi.fn(),
    };

    const service = new URL("https://relay.example");
    const root = createRoot();
    act(() =>
      root.render(
        <BotChatScreen
          service={service}
          environmentId="env-mac"
          environmentName="MacBook Pro"
          online
          botId="nova"
          active
          tablet
          now={3000}
          onOpenTerminal={vi.fn()}
        />,
      ),
    );

    const startersGroup = byTestId(root, "bot-first-message-starters");
    expect(startersGroup.props.accessibilityLabel).toBe("Starters");
    for (let i = 0; i < BOT_CONVERSATION_STARTERS.length; i += 1) {
      const btn = byTestId(root, `bot-starter-${i}`);
      expect(btn.props.accessibilityRole).toBe("button");
    }

    const guardrailsRow = byTestId(root, "bot-first-message-guardrails");
    expect(JSON.stringify(guardrailsRow.children)).toContain(DEFAULT_GUARDRAILS_SUMMARY);

    // Tapping View opens the home panel straight into Settings (Guardrails).
    act(() => byTestId(root, "bot-guardrails-view-button").props.onPress());
    expect(byTestId(root, "bot-home-settings")).toBeDefined();

    // A fresh start is said in the chat, until the next message.
    const freshNotice = () =>
      root.container.queryAll((n) => n.props.testID === "bot-chat-fresh-notice");
    act(() => byTestId(root, "bot-fresh-start-confirm").props.onPress());
    expect(JSON.stringify(freshNotice()[0]?.children)).toContain(
      "Nova starts fresh with your next message.",
    );

    // Tapping a starter sends that exact text as the first user message.
    await act(async () => {
      await byTestId(root, "bot-starter-0").props.onPress();
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(BOT_CONVERSATION_STARTERS[0]);

    // Once a user_message is present (e.g. after sending or reloading), starters disappear.
    mockConvState.current = {
      ...mockConvState.current,
      state: {
        ...mockConvState.current.state,
        bot: { ...bot, lastMessageSeq: bot.lastMessageSeq + 1 },
        items: [
          ...createdItems,
          {
            kind: "user_message",
            source: { kind: "chat_account", label: "\u05d0\u05d1 (Chat)" },
            id: "u-1",
            botId: "nova",
            conversationId: "nova",
            seq: 3,
            turnId: "t-1",
            text: BOT_CONVERSATION_STARTERS[0]!,
            steered: false,
            createdAt: 2000,
          },
        ],
      },
    };
    act(() =>
      root.render(
        <BotChatScreen
          service={service}
          environmentId="env-mac"
          environmentName="MacBook Pro"
          online
          botId="nova"
          active
          tablet
          now={3000}
          onOpenTerminal={vi.fn()}
        />,
      ),
    );

    expect(
      root.container.queryAll((n) => n.props.testID === "bot-first-message-starters"),
    ).toHaveLength(0);
    expect(
      root.container.queryAll((n) => n.props.testID === "bot-first-message-guardrails"),
    ).toHaveLength(0);
    expect(
      root.container
        .queryAll((n) => n.props.className === "self-end pr-4 text-label text-fg-muted")[0]
        ?.children.join(""),
    ).toContain("\u2068\u05d0\u05d1 (Chat)\u2069");
    expect(freshNotice()).toHaveLength(0);
    act(() => root.unmount());
  });
});
