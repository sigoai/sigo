import { createBotConversationStore } from "@sigo/bots/client";
import { type BotConversationItem, type BotSummary } from "@sigo/bots/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  createElement,
  useImperativeHandle,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { AccessibilityInfo } from "react-native";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { VoiceDictationBackend } from "../dictation/voice-dictation.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { barItem, headerSubviews, pressMenuRow, stackItemHeader } from "../page-header/testing.ts";
import { botDrafts } from "../terminal-drafts.ts";
import { outsideTarget } from "../test/bot-outside.ts";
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
  it("supports collapsed activity expansion, hold-to-dictate into draft without auto-sending, and iPad collapsible home column", async () => {
    const sendMessage = vi.fn(async () => undefined);
    const stopTurn = vi.fn(async () => {
      throw new Error("Stop didn't take effect: the Bot is still working. Try again.");
    });
    const bot = sampleBot("iris", { runtime: "cloud" });
    mockConvState.current = {
      state: {
        bot,
        items: [
          {
            kind: "activity_summary",
            id: "act-1",
            botId: "iris",
            conversationId: "iris",
            turnId: "t0",
            label: "Worked for 6m",
            seq: 1,
            durationMs: 360_000,
            createdAt: 1000,
            entries: [
              {
                id: "e-1",
                kind: "delegated_answer",
                question: "Create index concurrently?",
                answer: "Use PostgreSQL index concurrently",
                createdAt: 1000,
              },
            ],
          },
          {
            id: "assistant-t0",
            botId: "iris",
            conversationId: "iris",
            kind: "assistant_message",
            turnId: "t0",
            seq: 2,
            parts: [
              {
                kind: "text",
                id: "reply-t0",
                text: [
                  "[Website](https://example.com) [Mail](mailto:bot@example.com) [Unsafe](javascript:alert(1))",
                  "![No fetch](https://example.invalid/image.png) <img src='https://example.invalid/html.png'>",
                  "",
                  "| Header | Wider column |",
                  "| --- | --- |",
                  "| Value | Another value |",
                  "",
                  "```txt",
                  "<img src='preserve as code'>",
                  "```",
                ].join("\n"),
              },
            ],
            createdAt: 1100,
          },
        ],
        documents: [],
        outsideConversations: [],
        decisionCards: [],
        activeTurn: {
          conversationId: "iris",
          turnId: "t1",
          startedAt: 2000,
          parts: [{ id: "reply", kind: "text", text: "**Streaming reply" }],
        },
        deleted: false,
      },
      loading: false,
      failure: null,
      retry: vi.fn(),
      sending: false,
      stopping: false,
      stopTurn,
      localTasks: noLocalTasks(),
      answeringCardId: null,
      previewBusy: false,
      sendMessage,
      answerCard: vi.fn(),
      replyCard: vi.fn(),
      freshStart: { pending: false, problem: null, waiting: false, reset: vi.fn(), start: vi.fn() },
      updateBotAction: vi.fn(),
      updatePolicy: vi.fn(),
      saveDocument: vi.fn(),
      removeBot: vi.fn(),
      openPreview: vi.fn(),
    };

    mockLiveConversation.apply({
      kind: "snapshot",
      revision: 1,
      environmentId: bot.environmentId,
      bots: [bot],
      conversation: {
        bot,
        items: [],
        outsideConversations: [],
        decisionCards: [],
        documents: [],
        activeTurn: {
          conversationId: "iris",
          turnId: "t1",
          startedAt: 2000,
          parts: [
            { id: "status", kind: "status", status: "thinking" },
            { id: "reply", kind: "text", text: "**Streaming reply" },
          ],
        },
      },
    });

    const voiceBackend: VoiceDictationBackend = {
      isAvailable: () => true,
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => "Also open a task for Chrome"),
      cancel: vi.fn(async () => undefined),
    };

    const queryClient = createTestQueryClient();
    mockConvState.current = { ...mockConvState.current, outsideTarget: outsideTarget(bot) };
    const root = createRoot();
    const render = () =>
      act(() =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <PageStack screenId="bot-iris" header={{ title: "Bot", hideBackButton: true }}>
              <BotChatScreen
                service={new URL("https://relay.example")}
                environmentId="env-cloud"
                environmentName="Cloud"
                online
                botId="iris"
                active
                tablet
                now={3000}
                onOpenTerminal={vi.fn()}
                voiceBackend={voiceBackend}
              />
            </PageStack>
          </QueryClientProvider>,
        ),
      );

    render();

    const more = barItem(stackItemHeader(root.container, "bot-iris"), "More");
    act(() => pressMenuRow(more, "Outside conversations"));
    await act(async () => {
      await vi.waitFor(() =>
        expect(
          byTestId(root, "bot-outside-list").queryAll(
            (node) => node.props.children === "Payout export",
          ),
        ).toHaveLength(1),
      );
    });

    const history = byTestId(root, "bot-msg-assistant-2");
    expect(
      history
        .queryAll((node) => node.props.accessibilityRole === "link")
        .map((node) => node.props.children),
    ).toEqual(["Website", "Mail"]);
    expect(
      history
        .queryAll((node) => node.type === "ScrollView" && node.props.horizontal)
        .map((node) => node.props.accessibilityLabel),
    ).toEqual(["Table", "Code"]);
    expect(
      history.queryAll(
        (node) =>
          node.type === "Text" &&
          typeof node.props.children === "string" &&
          node.props.children.includes("example.invalid"),
      ),
    ).toHaveLength(0);

    const timeline = byTestId(root, "bot-chat-timeline");
    act(() => {
      timeline.props.onScrollBeginDrag({
        nativeEvent: { contentOffset: { y: 800 } },
      });
      timeline.props.onScroll({
        nativeEvent: {
          contentOffset: { y: 740 },
          contentSize: { height: 1100 },
          layoutMeasurement: { height: 300 },
        },
      });
    });
    act(() => {
      timeline.props.onScrollEndDrag();
      timeline.props.onScroll({
        nativeEvent: {
          contentOffset: { y: 800 },
          contentSize: { height: 1100 },
          layoutMeasurement: { height: 300 },
        },
      });
    });
    act(() => byTestId(root, "bot-jump-to-latest").props.onPress());
    expect(scrollToEnd).toHaveBeenCalledWith({ animated: false });
    expect(
      root.container.queryAll((node) => node.props.testID === "bot-jump-to-latest"),
    ).toHaveLength(0);

    const activityToggle = byTestId(root, "bot-activity-toggle-t1");
    expect(activityToggle.props.accessibilityLabel).toBe("Thinking\u2026");
    expect(activityToggle.props.accessibilityState).toEqual({ expanded: false });
    act(() => activityToggle.props.onPress());
    expect(byTestId(root, "bot-activity-toggle-t1").props.accessibilityState).toEqual({
      expanded: true,
    });
    expect(
      root.container.queryAll((node) => node.props.testID === "bot-activity-entries-t1"),
    ).toHaveLength(0);
    act(() => {
      mockLiveConversation.apply({
        kind: "part_started",
        revision: 2,
        botId: "iris",
        conversationId: "iris",
        turnId: "t1",
        startedAt: 2000,
        part: {
          kind: "activity",
          id: "receipt",
          entries: [
            {
              kind: "memory_receipt",
              id: "receipt",
              summary: "Updated MEMORY.md",
              addedLine: "Review the source.",
              createdAt: 1,
            },
          ],
        },
      });
    });
    expect(
      byTestId(root, "bot-activity-entries-t1").queryAll(
        (node) => node.type === "Text" && node.props.children === "Review the source.",
      ),
    ).toHaveLength(1);
    const liveReply = byTestId(root, "bot-chat-streaming");
    expect(
      liveReply.queryAll(
        (node) =>
          node.type === "Text" &&
          node.props.className === "font-semibold" &&
          node.props.children === "Streaming reply",
      ),
    ).toHaveLength(1);

    act(() => {
      mockLiveConversation.apply({
        kind: "part_reset",
        revision: 2,
        botId: "iris",
        conversationId: "iris",
        turnId: "t1",
        partId: "reply",
      });
      mockLiveConversation.apply({
        kind: "part_delta",
        revision: 3,
        botId: "iris",
        conversationId: "iris",
        turnId: "t1",
        partId: "reply",
        offset: 0,
        delta: "**Retried reply**",
      });
    });
    expect(
      byTestId(root, "bot-chat-streaming").queryAll(
        (node) => node.type === "Text" && node.props.children === "Retried reply",
      ),
    ).toHaveLength(1);

    act(() =>
      mockLiveConversation.apply({
        kind: "part_completed",
        revision: 4,
        botId: "iris",
        conversationId: "iris",
        turnId: "t1",
        part: { id: "reply", kind: "text", text: "**Retried reply** **Final**" },
      }),
    );
    expect(
      byTestId(root, "bot-chat-streaming").queryAll(
        (node) => node.type === "Text" && node.props.children === "Final",
      ),
    ).toHaveLength(1);

    expect(byTestId(root, "bot-chat-stop").props.accessibilityLabel).toBe("Stop");
    await act(async () => byTestId(root, "bot-chat-stop").props.onPress());
    expect(stopTurn).toHaveBeenCalledWith("t1");
    expect(byTestId(root, "bot-chat-stop-notice").props.children).toMatch(
      /Stop didn't take effect/,
    );
    mockConvState.current = { ...mockConvState.current, stopping: true };
    render();
    expect(byTestId(root, "bot-chat-stop").props).toMatchObject({
      accessibilityLabel: "Stopping",
      disabled: true,
    });
    mockConvState.current = { ...mockConvState.current, stopping: false };
    render();

    // An answer from before Local Tasks stays readable in the collapsed activity.
    act(() => byTestId(root, "bot-activity-toggle-act-1").props.onPress());
    const [answered] = byTestId(root, "bot-activity-entries-act-1").queryAll(
      (node) => node.type === "Text",
    );
    expect(answered?.props.children).toBe(
      "Answered automatically: Use PostgreSQL index concurrently",
    );

    // Hold-to-dictate populates draft WITHOUT auto-sending.
    await act(async () => {
      byTestId(root, "bot-chat-mic").props.onPressIn({ nativeEvent: { pageY: 500 } });
    });
    expect(byTestId(root, "bot-voice-waveform")).toBeDefined();
    await act(async () => {
      byTestId(root, "bot-chat-mic").props.onPressOut();
    });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(byTestId(root, "bot-chat-input").props.value).toBe("Also open a task for Chrome");
    expect(byTestId(root, "bot-voice-transcribed-hint")).toBeDefined();

    expect(root.container.queryAll((n) => n.props.testID === "bot-chat-stop")).toHaveLength(0);

    // Explicit Send submits the reviewed draft.
    await act(async () => {
      byTestId(root, "bot-chat-send").props.onPress();
    });
    expect(sendMessage).toHaveBeenCalledWith("Also open a task for Chrome");

    mockConvState.current = {
      ...mockConvState.current,
      state: {
        ...mockConvState.current.state,
        activeTurn: null,
        items: [
          ...mockConvState.current.state.items,
          {
            kind: "system_notice",
            id: "notice-2",
            botId: "iris",
            conversationId: "iris",
            seq: 2,
            code: "stopped",
            text: "Stopped",
            createdAt: 3000,
          },
        ],
      },
    };
    render();
    expect(byTestId(root, "bot-turn-stopped").props.children).toBe("Stopped");

    const announce = vi.mocked(AccessibilityInfo.announceForAccessibility);
    expect(announce).not.toHaveBeenCalled();
    const reconnect = {
      kind: "snapshot",
      revision: 5,
      environmentId: bot.environmentId,
      bots: [bot],
      conversation: {
        bot,
        items: [
          {
            kind: "assistant_message",
            id: "assistant-t1",
            botId: "iris",
            conversationId: "iris",
            turnId: "t1",
            seq: 3,
            parts: [{ id: "reply", kind: "text", text: "Finished while disconnected" }],
            createdAt: 3000,
          },
        ],
        activeTurn: null,
        documents: [],
        outsideConversations: [],
        decisionCards: [],
      },
    } as const;
    act(() => {
      mockLiveConversation.disconnect();
      mockLiveConversation.apply(reconnect);
      mockLiveConversation.apply(reconnect);
    });
    expect(announce).toHaveBeenCalledExactlyOnceWith("Finished while disconnected");

    // On iPad, tapping the Bot name capsule in the column bar toggles the collapsible right-hand Bot home column.
    expect(root.container.queryAll((n) => n.props.testID === "ipad-bot-home-column")).toHaveLength(
      0,
    );
    const columnBar = stackItemHeader(root.container, "bot-iris");
    expect(columnBar).toMatchObject({ hidden: false, title: "Iris", hideBackButton: true });
    expect(root.container.queryAll((n) => n.props.testID === "bot-chat-name-capsule")).toHaveLength(
      0,
    );
    const [capsuleView] = headerSubviews(columnBar, "ScreenStackHeaderCenterView");
    const capsule = createRoot();
    act(() => capsule.render((capsuleView?.props as { children: ReactElement }).children));
    act(() => byTestId(capsule, "bot-chat-name-capsule").props.onPress());
    act(() => capsule.unmount());
    expect(byTestId(root, "ipad-bot-home-column")).toBeDefined();
    act(() => root.unmount());
  });

  it("says that a computer is offline only when it is, and sends once it is connected", async () => {
    const sendMessage = vi.fn(async () => undefined);
    const queryClient = createTestQueryClient();
    const render = (online: boolean, readOnlySource: "live" | "snapshot") => {
      mockConvState.current = {
        ...mockConvState.current,
        state: {
          bot: sampleBot("iris"),
          items: [],
          documents: [],
          outsideConversations: [],
          decisionCards: [],
          activeTurn: null,
          deleted: false,
        },
        loading: false,
        failure: null,
        sending: false,
        stopping: false,
        quotaExhausted: false,
        readOnlySource,
        localTasks: noLocalTasks(),
        sendMessage,
      };
      act(() =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <PageStack screenId="bot-iris" header={{ title: "Bot", hideBackButton: true }}>
              <BotChatScreen
                service={new URL("https://relay.example")}
                environmentId="env-mac"
                environmentName="MacBook"
                decision="task:t1:r2"
                online={online}
                botId="iris"
                active
                now={3000}
                onOpenTerminal={vi.fn()}
              />
            </PageStack>
          </QueryClientProvider>,
        ),
      );
    };
    const shown = (id: string) =>
      root.container.queryAll((node) => node.props.testID === id).length > 0;
    const root = createRoot();

    render(false, "snapshot");
    expect(shown("bot-chat-offline-strip")).toBe(true);
    expect(
      root.container.queryAll(
        (node) => node.props.children === "Computer offline. Reconnect to check this decision.",
      ),
    ).toHaveLength(1);
    expect(shown("bot-chat-connecting")).toBe(false);

    render(true, "snapshot");
    expect(shown("bot-chat-offline-strip")).toBe(false);
    expect(byTestId(root, "bot-chat-connecting").props.children).toBe("Connecting to MacBook…");
    expect(
      root.container.queryAll(
        (node) => node.props.children === "Computer offline. Reconnect to check this decision.",
      ),
    ).toHaveLength(0);

    render(true, "live");
    expect(shown("bot-chat-offline-strip")).toBe(false);
    expect(shown("bot-chat-connecting")).toBe(false);
    act(() => byTestId(root, "bot-chat-input").props.onChangeText("Hello"));
    await act(async () => byTestId(root, "bot-chat-send").props.onPress());
    expect(sendMessage).toHaveBeenCalledWith("Hello");
    act(() => root.unmount());
  });

  it("is a chat from the first frame, and says so when the wait gets long", () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    const root = createRoot();
    const shown = (id: string) =>
      root.container.queryAll((node) => node.props.testID === id).length > 0;
    const bones = () => byTestId(root, "bot-chat-loading").children.length;
    const render = (listedBot: BotSummary | undefined) => {
      mockConvState.current = {
        ...mockConvState.current,
        state: { ...mockConvState.current.state, bot: undefined, items: [], activeTurn: null },
        listedBot,
        loading: true,
        failure: null,
        readOnlySource: "live",
        retry,
      };
      act(() =>
        root.render(
          <PageStack screenId="bot-iris" header={{ title: "Bot", hideBackButton: true }}>
            <BotChatScreen
              service={new URL("https://relay.example")}
              environmentId="env-mac"
              environmentName="MacBook"
              botName="Iris"
              botId="iris"
              active
              now={3000}
              onOpenTerminal={vi.fn()}
            />
          </PageStack>,
        ),
      );
    };
    try {
      render(undefined);
      // From a notification only the name is known.
      expect(byTestId(root, "bot-chat-input").props.placeholder).toBe("Message Iris");
      render(sampleBot("iris"));
      expect(shown("bot-chat-timeline")).toBe(false);
      expect(shown("bot-first-message-starters")).toBe(false);
      expect(shown("bot-chat-connecting")).toBe(false);
      expect(bones()).toBe(0);
      act(() => vi.advanceTimersByTime(300));
      expect(bones()).toBe(1);

      // A draft can be written and waits for the chat.
      expect(byTestId(root, "bot-chat-input").props.editable).toBe(true);
      act(() => byTestId(root, "bot-chat-input").props.onChangeText("Hello"));
      expect(byTestId(root, "bot-chat-send").props.disabled).toBe(true);

      act(() => vi.advanceTimersByTime(7_700));
      expect(shown("bot-chat-loading-slow")).toBe(true);
      act(() => byTestId(root, "bot-chat-loading-retry").props.onPress());
      expect(retry).toHaveBeenCalledOnce();
      expect(shown("bot-chat-loading-slow")).toBe(false);
      expect(byTestId(root, "bot-chat-input").props.value).toBe("Hello");
    } finally {
      act(() => root.unmount());
      vi.useRealTimers();
    }
  });
});
