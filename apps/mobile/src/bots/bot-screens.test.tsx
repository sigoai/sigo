import { createBotConversationStore } from "@sigo/bots/client";
import {
  BOT_CONVERSATION_STARTERS,
  DEFAULT_GUARDRAILS_SUMMARY,
  type BotConversationItem,
  type BotDecisionCardView,
  type BotSummary,
  type CreateBotRequest,
} from "@sigo/bots/contract";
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

import { PageStack } from "../page-header/page-stack.tsx";
import { barItem, headerSubviews, stackItemHeader } from "../page-header/testing.ts";
import { botDrafts } from "../terminal-drafts.ts";
import type { AccountBotEntry } from "./bot-preferences.ts";
import type { BotConversationActions } from "./use-bot-conversation.ts";
import type { VoiceDictationBackend } from "./voice-dictation.ts";

vi.mock("react-native-reanimated", () => ({ useReducedMotion: () => false }));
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
    Segmented: host("Segmented"),
    Sheet: host("Sheet"),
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
vi.mock("./bot-model-section.tsx", async () => {
  const { createElement } = await import("react");
  return {
    BotModelSection: (props: Record<string, unknown>) => createElement("BotModelSection", props),
    useCodingPlanSignIn: () => ({ pending: false, start: vi.fn() }),
  };
});
const mockLiveConversation = createBotConversationStore("iris");
vi.mock("./use-bot-conversation.ts", () => ({
  useBotConversation: () => ({ ...mockConvState.current, liveConversation: mockLiveConversation }),
}));

const { BotsListScreen, BotsSidebarSection } = await import("./bots-list-screen.tsx");
const { BotChatScreen } = await import("./bot-chat-screen.tsx");
const { BotDecisionScreen } = await import("./bot-decision-screen.tsx");
const { MobileScreenStack } = await import("../mobile-stack.tsx");
const { NewBotModal } = await import("./new-bot-sheet.tsx");
const { buildLivePreviewRedeemUrl } = await import("./live-preview-sheet.tsx");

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
    autonomyLevel: "routine_questions",
    guardrails: [],
    ...overrides,
  };
}

describe("BotsListScreen and iPad BotsSidebarSection (IOSBotsList / IPadSplit)", () => {
  it("renders Bot rows with amber pending counts, desaturated offline rows, and swipe-left Mute/Pin ONLY", () => {
    const entries: AccountBotEntry[] = [
      {
        environmentId: "env-cloud",
        environmentName: "Cloud",
        online: true,
        bot: sampleBot("iris", { runtime: "cloud", needsYouCount: 2 }),
      },
      {
        environmentId: "env-mac",
        environmentName: "MacBook",
        online: false,
        queuedEvents: 2,
        bot: sampleBot("pr", { needsYouCount: 0, lastActivityAt: 1500 }),
      },
    ];
    const onOpenBot = vi.fn();
    const onNewBot = vi.fn();
    const root = createRoot();
    act(() =>
      root.render(
        <BotsListScreen
          entries={entries}
          prefs={{ muted: [], pinned: [] }}
          now={3000}
          loading={false}
          onOpenBot={onOpenBot}
          onNewBot={onNewBot}
          onToggleMute={vi.fn()}
          onTogglePin={vi.fn()}
        />,
      ),
    );

    // Swipe actions strictly contain only Pin and Mute (never approve or delete).
    const swipe = byTestId(root, "bot-row-swipe-iris");
    const actionKeys = (swipe.props.actions as Array<{ key: string }>).map((a) => a.key);
    expect(actionKeys).toEqual(["pin", "mute"]);

    // Amber pending count shown on Iris.
    expect(byTestId(root, "bot-row-count-iris")).toBeDefined();

    // Tapping row opens full-screen BotConversation.
    act(() => byTestId(root, "bot-row-iris").props.onPress());
    expect(onOpenBot).toHaveBeenCalledWith({ environmentId: "env-cloud", botId: "iris" });

    // Pinned native bar (decision 0126): large `Bots` title that collapses on scroll, trailing `New Bot` item,
    // and no in-content title row scrolling away with the list.
    const header = stackItemHeader(root.container);
    expect(header).toMatchObject({ hidden: false, title: "Bots", largeTitle: true });
    const newBot = barItem(header, "New Bot");
    expect(newBot).toMatchObject({ type: "button", icon: { type: "sfSymbol", name: "plus" } });
    expect(header.headerRightBarButtonItems).toHaveLength(1);
    expect(
      root.container.queryAll((n) => n.type === "Text" && n.props.children === "Bots"),
    ).toHaveLength(0);
    expect(root.container.queryAll((n) => n.props.testID === "bots-new-button")).toHaveLength(0);
    expect(byTestId(root, "bots-list-screen").props.contentInsetAdjustmentBehavior).toBe(
      "automatic",
    );
    act(() => {
      if (newBot?.type === "button") newBot.onPress();
    });
    expect(onNewBot).toHaveBeenCalledTimes(1);

    // iPad sidebar section renders single-line rows and selects Bot.
    const onSelectBot = vi.fn();
    act(() =>
      root.render(
        <BotsSidebarSection
          entries={entries}
          prefs={{ muted: [], pinned: [] }}
          now={3000}
          selected={{ environmentId: "env-cloud", botId: "iris" }}
          onSelectBot={onSelectBot}
          onNewBot={onNewBot}
        />,
      ),
    );
    act(() => byTestId(root, "sidebar-bot-pr").props.onPress());
    expect(onSelectBot).toHaveBeenCalledWith({ environmentId: "env-mac", botId: "pr" });
    act(() => root.unmount());
  });
});

describe("BotDecisionScreen (IOSBotChat page=card)", () => {
  it("pins a standard native bar with an Inbox back item, the card title and pending count, and Open terminal", () => {
    const onClose = vi.fn();
    const onOpenTerminal = vi.fn();
    const terminalRef = { environmentId: "env-cloud", sessionId: "s1", paneId: "p1" };
    const card = {
      id: "card-guardrail",
      botId: "iris",
      taskId: "task-43",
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
        actionCommand: "psql -f migrations/0312_orders_idx.sql",
        detail: "On cloud-1",
        terminalRef,
      },
    } as unknown as BotDecisionCardView;
    const root = createRoot();
    act(() =>
      root.render(
        <BotDecisionScreen
          service={new URL("https://relay.example")}
          botName="Iris"
          card={card}
          moreCount={1}
          onClose={onClose}
          onAnswer={vi.fn(async () => ({ ok: true }))}
          onOpenTerminal={onOpenTerminal}
        />,
      ),
    );

    const header = stackItemHeader(root.container);
    expect(header).toMatchObject({ hidden: false, title: "Iris · guardrail", largeTitle: false });
    const back = barItem(header, "Back to Inbox");
    expect(back).toMatchObject({
      type: "button",
      title: "Inbox",
      icon: { type: "sfSymbol", name: "chevron.backward" },
    });
    expect(header.headerLeftBarButtonItems).toEqual([back]);
    const [titleView] = headerSubviews(header, "ScreenStackHeaderCenterView");
    const title = createRoot();
    act(() => title.render((titleView?.props as { children: ReactElement }).children));
    const texts = title.container
      .queryAll((n) => n.type === "Text")
      .map((n) => n.props.children as string);
    expect(texts).toEqual(["Iris · guardrail", "1 more needs you"]);
    // The old in-content top bar is gone.
    expect(
      root.container.queryAll((n) => n.props.testID === "bot-decision-screen-close"),
    ).toHaveLength(0);

    act(() => {
      if (back?.type === "button") back.onPress();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    const terminal = barItem(header, "Open terminal");
    act(() => {
      if (terminal?.type === "button") terminal.onPress();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onOpenTerminal).toHaveBeenCalledWith(terminalRef);
    act(() => title.unmount());
    act(() => root.unmount());
  });
});

describe("BotChatScreen (IOSBotChat)", () => {
  it("supports collapsed activity expansion with Correct on DelegatedAnswer, hold-to-dictate into draft without auto-sending, and iPad collapsible home column", async () => {
    const sendMessage = vi.fn(async () => undefined);
    const correctDelegated = vi.fn(async () => undefined);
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
            turnId: "t0",
            label: "Worked for 6m",
            seq: 1,
            durationMs: 360_000,
            createdAt: 1000,
            entries: [
              {
                id: "e-1",
                kind: "delegated_answer",
                delegatedAnswerId: "del-1",
                taskId: "task-1",
                taskNumber: 1,
                question: "Create index concurrently?",
                answer: "Use PostgreSQL index concurrently",
                policyReason: "routine_questions",
                createdAt: 1000,
              },
            ],
          },
          {
            id: "assistant-t0",
            botId: "iris",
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
        tasks: [],
        decisionCards: [],
        delegatedAnswers: [],
        proofs: [],
        activeTurn: {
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
      answeringCardId: null,
      previewBusy: false,
      sendMessage,
      answerCard: vi.fn(),
      replyCard: vi.fn(),
      correctDelegated,
      updateBotAction: vi.fn(),
      updatePolicy: vi.fn(),
      saveDocument: vi.fn(),
      removeBot: vi.fn(),
      openPreview: vi.fn(),
      fetchDiff: vi.fn(),
    };

    mockLiveConversation.apply({
      kind: "snapshot",
      revision: 1,
      environmentId: bot.environmentId,
      bots: [bot],
      conversation: {
        bot,
        items: [],
        tasks: [],
        decisionCards: [],
        proofs: [],
        delegatedAnswers: [],
        documents: [],
        activeTurn: {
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

    const root = createRoot();
    const render = () =>
      act(() =>
        root.render(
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
          </PageStack>,
        ),
      );

    render();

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
        turnId: "t1",
        partId: "reply",
      });
      mockLiveConversation.apply({
        kind: "part_delta",
        revision: 3,
        botId: "iris",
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

    // Expand collapsed activity and submit a correction on the DelegatedAnswer.
    act(() => byTestId(root, "bot-activity-toggle-act-1").props.onPress());
    act(() => byTestId(root, "bot-delegated-correct-del-1").props.onPress());
    act(() =>
      byTestId(root, "bot-delegated-input-del-1").props.onChangeText("Use a staged rollout"),
    );
    await act(async () => {
      await byTestId(root, "bot-delegated-submit-del-1").props.onPress();
    });
    expect(correctDelegated).toHaveBeenCalledWith("del-1", "Use a staged rollout");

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
            turnId: "t1",
            seq: 3,
            parts: [{ id: "reply", kind: "text", text: "Finished while disconnected" }],
            createdAt: 3000,
          },
        ],
        activeTurn: null,
        documents: [],
        tasks: [],
        decisionCards: [],
        proofs: [],
        delegatedAnswers: [],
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

  it("builds authenticated in-app Live Preview redeem URLs preserving single-use grant tokens", () => {
    const grant = {
      ok: true as const,
      proofId: "proof-41",
      title: "Live preview · pay page",
      state: "ready" as const,
      grantToken: "tok_secret_once",
      redeemPath: "/preview/redeem?grant=tok_secret_once",
      expiresAt: 999999,
    };
    expect(buildLivePreviewRedeemUrl(new URL("https://relay.example"), grant)).toBe(
      "https://relay.example/preview/redeem?grant=tok_secret_once",
    );
    expect(
      buildLivePreviewRedeemUrl(
        new URL("https://relay.example"),
        grant,
        "11111111-1111-4111-8111-111111111111",
      ),
    ).toBe(
      "https://relay.example/v1/environments/11111111-1111-4111-8111-111111111111/preview/redeem?grant=tok_secret_once",
    );
  });

  it("renders zero-wake quota lock card and Load earlier messages while keeping history viewable", async () => {
    const loadEarlierMessages = vi.fn(async () => undefined);
    const onViewPlans = vi.fn();
    const onMoveBackToLocal = vi.fn();
    mockConvState.current = {
      state: {
        bot: sampleBot("bot-cloud", {
          name: "Iris",
          runtime: "cloud",
          status: "quota_exhausted",
        }),
        items: [
          {
            id: "m1",
            botId: "bot-cloud",
            turnId: "turn-1",
            seq: 1,
            kind: "assistant_message",
            parts: [
              {
                id: "reply",
                kind: "text",
                text: "Historical reply remains viewable while quota-locked.",
              },
            ],
            createdAt: 1_000,
          },
        ],
        documents: [],
        tasks: [],
        decisionCards: [],
        delegatedAnswers: [],
        proofs: [],
        activeTurn: null,
        deleted: false,
      },
      loading: false,
      failure: null,
      retry: vi.fn(),
      sending: false,
      stopping: false,
      stopTurn: vi.fn(async () => undefined),
      answeringCardId: null,
      previewBusy: false,
      readOnlySource: "snapshot",
      quotaExhausted: true,
      hasEarlierMessages: true,
      loadingEarlier: false,
      loadEarlierMessages,
      sendMessage: vi.fn(async () => undefined),
      answerCard: vi.fn(),
      replyCard: vi.fn(async () => undefined),
      correctDelegated: vi.fn(async () => undefined),
      updateBotAction: vi.fn(async () => undefined),
      updatePolicy: vi.fn(async () => undefined),
      saveDocument: vi.fn(async () => undefined),
      removeBot: vi.fn(async () => undefined),
      openPreview: vi.fn(),
      fetchDiff: vi.fn(),
    };

    const root = createRoot();
    act(() => {
      root.render(
        <BotChatScreen
          service={new URL("https://relay.example")}
          environmentId="env-cloud-1"
          environmentName="cloud-1"
          online={false}
          quotaExhausted
          resetTimeLabel="8:00"
          botId="bot-cloud"
          active
          now={2_000}
          onOpenTerminal={vi.fn()}
          onViewPlans={onViewPlans}
          onMoveBackToLocal={onMoveBackToLocal}
        />,
      );
    });

    expect(byTestId(root, "bot-msg-assistant-1")).toBeDefined();
    expect(byTestId(root, "bot-chat-quota-lock-card")).toBeDefined();
    expect(root.container.queryAll((n) => n.props.testID === "bot-chat-input")).toHaveLength(0);

    await act(async () => {
      await byTestId(root, "bot-load-earlier").props.onPress();
    });
    expect(loadEarlierMessages).toHaveBeenCalledTimes(1);

    act(() => byTestId(root, "bot-chat-view-plans").props.onPress());
    act(() => byTestId(root, "bot-chat-move-local").props.onPress());
    expect(onViewPlans).toHaveBeenCalledTimes(1);
    expect(onMoveBackToLocal).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  it("renders simplified NewBotModal without templates, responsibility, Agent row, or import, and reflects Free plan cloud lock and Upgrade to Pro", () => {
    const onClose = vi.fn();
    const onUpgrade = vi.fn();
    const root = createRoot();
    act(() => {
      root.render(
        <NewBotModal
          visible
          computers={[{ id: "local-1", name: "MacBook Pro", online: true }]}
          cloudUsage={{
            accountId: "acct_1",
            day: "2026-12-11",
            plan: "free",
            limitSeconds: 0,
            usedSeconds: 0,
            remainingSeconds: 0,
            usageRatio: 0,
            warning80: false,
            exhausted: true,
            resetsAt: "2026-12-12T00:00:00.000Z",
            environments: [],
          }}
          existingCount={0}
          onClose={onClose}
          onUpgrade={onUpgrade}
          onCreate={vi.fn(async () => undefined)}
        />,
      );
    });

    const treeText = JSON.stringify(root.container.toJSON());

    // Removed elements must not appear.
    for (const removedId of [
      "new-bot-preset-issue-to-pr",
      "new-bot-preset-blank",
      "new-bot-responsibility-input",
      "new-bot-agent-toggle",
      "new-bot-import-toggle",
      "new-bot-import-input",
      "new-bot-cancel",
    ]) {
      expect(root.container.queryAll((n) => n.props.testID === removedId)).toHaveLength(0);
    }
    expect(treeText).not.toContain("Cloud environment");
    expect(treeText).not.toContain("Free trial");
    expect(treeText).not.toContain("free forever");
    expect(treeText).not.toContain("this month");

    // Kept board elements: default name Nova, Change avatar, Close, Runs on cards, Create.
    expect(byTestId(root, "new-bot-name-input").props.value).toBe("Nova");
    expect(byTestId(root, "new-bot-shuffle-avatar").props.accessibilityLabel).toBe("Change avatar");
    expect(byTestId(root, "new-bot-close").props.accessibilityLabel).toBe("Close");
    expect(byTestId(root, "new-bot-runtime-local").props.accessibilityState).toEqual(
      expect.objectContaining({ checked: true }),
    );
    expect(JSON.stringify(byTestId(root, "new-bot-runtime-local-note").children)).toContain(
      "MacBook Pro online",
    );

    // Free plan locks Cloud computer with "Not on Free" and "Upgrade to Pro".
    const cloudRadio = byTestId(root, "new-bot-runtime-cloud");
    expect(cloudRadio.props.disabled).toBe(true);
    expect(cloudRadio.props.accessibilityState).toEqual(
      expect.objectContaining({ checked: false, disabled: true }),
    );
    expect(treeText).toContain("Cloud computer");
    expect(JSON.stringify(byTestId(root, "new-bot-runtime-cloud-note").children)).toContain(
      "Not on Free",
    );

    // Tapping Upgrade to Pro closes the sheet and navigates to the upgrade flow.
    const upgradeLink = byTestId(root, "new-bot-upgrade-link");
    expect(upgradeLink.props.accessibilityLabel).toBe("Upgrade to Pro");
    act(() => upgradeLink.props.onPress());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onUpgrade).toHaveBeenCalledTimes(1);

    // Clearing Name disables Create via resolveNewBotCreateDisabledReason.
    act(() => byTestId(root, "new-bot-name-input").props.onChangeText("   "));
    expect(byTestId(root, "new-bot-submit").props.disabled).toBe(true);

    act(() => root.unmount());
  });

  it("defaults NewBotModal to Cloud on Pro when local is offline, emits blank CreateBotRequest, and hands off to BotChatScreen with starters", async () => {
    const onProvisionCloud = vi.fn(async () => "cloud-auto-1");
    const onClose = vi.fn();
    let createdRequest: CreateBotRequest | undefined;
    let openedEnvId: string | undefined;
    const onCreate = vi.fn(async (envId: string, request: CreateBotRequest) => {
      openedEnvId = envId;
      createdRequest = request;
    });
    const root = createRoot();
    act(() => {
      root.render(
        <NewBotModal
          visible
          computers={[{ id: "local-1", name: "MacBook Pro", online: false }]}
          cloudUsage={{
            accountId: "acct_1",
            day: "2026-12-11",
            plan: "pro",
            limitSeconds: 3_600,
            usedSeconds: 720,
            remainingSeconds: 2_880,
            usageRatio: 0.2,
            warning80: false,
            exhausted: false,
            resetsAt: "2026-12-12T00:00:00.000Z",
            environments: [],
          }}
          existingCount={0}
          onClose={onClose}
          onProvisionCloud={onProvisionCloud}
          onCreate={onCreate}
        />,
      );
    });

    expect(byTestId(root, "new-bot-runtime-cloud").props.accessibilityState).toEqual(
      expect.objectContaining({ checked: true, disabled: false }),
    );
    expect(JSON.stringify(byTestId(root, "new-bot-runtime-local-note").children)).toContain(
      "MacBook Pro offline",
    );
    expect(JSON.stringify(byTestId(root, "new-bot-runtime-cloud-note").children)).toContain(
      "Pro · 48 min left today",
    );

    // Swap avatar before creating.
    act(() => byTestId(root, "new-bot-shuffle-avatar").props.onPress());

    await act(async () => {
      await byTestId(root, "new-bot-submit").props.onPress();
    });

    expect(onProvisionCloud).toHaveBeenCalledTimes(1);
    expect(openedEnvId).toBe("cloud-auto-1");
    expect(createdRequest).toEqual(
      expect.objectContaining({
        name: "Nova",
        preset: "blank",
        responsibility: "",
        runtime: "cloud",
        agentDriver: "claude-code",
      }),
    );
    expect(createdRequest).not.toHaveProperty("imports");
    expect(onClose).toHaveBeenCalledTimes(1);

    // Entering the created Bot conversation displays starters and guardrails.
    mockConvState.current = {
      state: {
        bot: sampleBot("nova-cloud", {
          name: "Nova",
          preset: "blank",
          responsibility: "",
          runtime: "cloud",
          needsYouCount: 0,
          inProgressCount: 0,
        }),
        items: [
          {
            kind: "system_notice",
            id: "n-cloud",
            botId: "nova-cloud",
            seq: 1,
            code: "created",
            text: "Just created · running on the cloud computer",
            createdAt: 1000,
          },
          {
            kind: "assistant_message",
            id: "a-cloud",
            botId: "nova-cloud",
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
        ],
        documents: [],
        tasks: [],
        decisionCards: [],
        delegatedAnswers: [],
        proofs: [],
        activeTurn: null,
        deleted: false,
      },
      loading: false,
      failure: null,
      retry: vi.fn(),
      sending: false,
      stopping: false,
      stopTurn: vi.fn(async () => undefined),
      answeringCardId: null,
      previewBusy: false,
      sendMessage: vi.fn(async () => undefined),
      answerCard: vi.fn(),
      replyCard: vi.fn(),
      correctDelegated: vi.fn(),
      updateBotAction: vi.fn(),
      updatePolicy: vi.fn(),
      saveDocument: vi.fn(),
      removeBot: vi.fn(),
      openPreview: vi.fn(),
      fetchDiff: vi.fn(),
    };
    act(() => {
      root.render(
        <BotChatScreen
          service={new URL("https://relay.example")}
          environmentId="cloud-auto-1"
          environmentName="Cloud computer"
          online
          botId="nova-cloud"
          active
          now={2000}
          onOpenTerminal={vi.fn()}
        />,
      );
    });
    expect(byTestId(root, "bot-first-message-starters")).toBeDefined();
    expect(byTestId(root, "bot-first-message-guardrails")).toBeDefined();
    act(() => root.unmount());
  });

  it("handles Max daily allowance and Pro daily quota exhaustion via the shared headless helper", () => {
    const root = createRoot();
    // Max plan with remaining daily quota.
    act(() => {
      root.render(
        <NewBotModal
          visible
          computers={[{ id: "local-1", name: "MacBook Pro", online: true }]}
          cloudUsage={{
            accountId: "acct_1",
            day: "2026-12-11",
            plan: "max",
            limitSeconds: 14_400,
            usedSeconds: 3_600,
            remainingSeconds: 10_800,
            usageRatio: 0.25,
            warning80: false,
            exhausted: false,
            resetsAt: "2026-12-12T00:00:00.000Z",
            environments: [],
          }}
          existingCount={0}
          onClose={vi.fn()}
          onCreate={vi.fn(async () => undefined)}
        />,
      );
    });
    expect(JSON.stringify(root.container.toJSON())).toContain("4 h a day");
    expect(JSON.stringify(byTestId(root, "new-bot-runtime-cloud-note").children)).toContain(
      "Max · 3 hours left today",
    );
    expect(byTestId(root, "new-bot-runtime-cloud").props.disabled).toBe(false);

    // Exhausted Pro plan locks Cloud computer and offers Upgrade to Max.
    act(() => {
      root.render(
        <NewBotModal
          visible
          computers={[{ id: "local-1", name: "MacBook Pro", online: false }]}
          cloudUsage={{
            accountId: "acct_1",
            day: "2026-12-11",
            plan: "pro",
            limitSeconds: 3_600,
            usedSeconds: 3_600,
            remainingSeconds: 0,
            usageRatio: 1,
            warning80: true,
            exhausted: true,
            resetsAt: "2026-12-12T00:00:00.000Z",
            environments: [],
          }}
          existingCount={0}
          onClose={vi.fn()}
          onCreate={vi.fn(async () => undefined)}
        />,
      );
    });
    expect(byTestId(root, "new-bot-runtime-cloud").props.disabled).toBe(true);
    expect(byTestId(root, "new-bot-runtime-local").props.accessibilityState).toEqual(
      expect.objectContaining({ checked: true }),
    );
    expect(JSON.stringify(byTestId(root, "new-bot-runtime-cloud-note").children)).toContain(
      "Today's cloud time used up",
    );
    expect(byTestId(root, "new-bot-upgrade-link").props.accessibilityLabel).toBe("Upgrade to Max");
    act(() => root.unmount());
  });

  it("keeps sheet free of extra computer selector chips, resolves the default online computer, closes, and resets state on reopen", async () => {
    const onClose = vi.fn();
    const onCreate = vi.fn(async () => undefined);
    const computers = [
      { id: "local-1", name: "MacBook Pro", online: false },
      { id: "local-2", name: "Mac Studio", online: true },
    ];
    const root = createRoot();
    act(() => {
      root.render(
        <NewBotModal
          visible
          computers={computers}
          existingCount={0}
          onClose={onClose}
          onCreate={onCreate}
        />,
      );
    });

    // No extra computer chips are rendered; the online computer is selected automatically.
    expect(
      root.container.queryAll((candidate) => candidate.props.testID === "new-bot-env-local-1"),
    ).toHaveLength(0);
    expect(
      root.container.queryAll((candidate) => candidate.props.testID === "new-bot-env-local-2"),
    ).toHaveLength(0);
    expect(JSON.stringify(byTestId(root, "new-bot-runtime-local-note").children)).toContain(
      "Mac Studio online",
    );
    act(() => byTestId(root, "new-bot-name-input").props.onChangeText("Atlas"));

    await act(async () => {
      await byTestId(root, "new-bot-submit").props.onPress();
    });
    expect(onCreate).toHaveBeenCalledWith(
      "local-2",
      expect.objectContaining({
        name: "Atlas",
        preset: "blank",
        responsibility: "",
        runtime: "local",
        agentDriver: "claude-code",
      }),
    );

    // Close button invokes onClose.
    act(() => byTestId(root, "new-bot-close").props.onPress());
    expect(onClose).toHaveBeenCalledTimes(2);

    // Reopening resets Name back to Nova.
    act(() => {
      root.render(
        <NewBotModal
          visible={false}
          computers={computers}
          existingCount={1}
          onClose={onClose}
          onCreate={onCreate}
        />,
      );
    });
    act(() => {
      root.render(
        <NewBotModal
          visible
          computers={computers}
          existingCount={1}
          onClose={onClose}
          onCreate={onCreate}
        />,
      );
    });
    expect(byTestId(root, "new-bot-name-input").props.value).toBe("Nova");
    act(() => root.unmount());
  });

  it("publishes the Bot name capsule into the pinned native bar behind the system back button and preserves unsent drafts across remounts", () => {
    const bot = sampleBot("iris", { runtime: "cloud" });
    mockConvState.current = {
      state: {
        bot,
        items: [],
        documents: [],
        tasks: [],
        decisionCards: [],
        delegatedAnswers: [],
        proofs: [],
        activeTurn: null,
        deleted: false,
      },
      loading: false,
      failure: null,
      retry: vi.fn(),
      sending: false,
      stopping: false,
      stopTurn: vi.fn(async () => undefined),
      answeringCardId: null,
      previewBusy: false,
      sendMessage: vi.fn(async () => undefined),
      answerCard: vi.fn(),
      replyCard: vi.fn(),
      correctDelegated: vi.fn(),
      updateBotAction: vi.fn(),
      updatePolicy: vi.fn(),
      saveDocument: vi.fn(),
      removeBot: vi.fn(),
      openPreview: vi.fn(),
      fetchDiff: vi.fn(),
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
        tasks: [],
        decisionCards: [],
        delegatedAnswers: [],
        proofs: [],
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
      answeringCardId: null,
      previewBusy: false,
      sendMessage: vi.fn(async () => undefined),
      answerCard: vi.fn(),
      replyCard: vi.fn(),
      correctDelegated: vi.fn(),
      updateBotAction: vi.fn(),
      updatePolicy: vi.fn(),
      saveDocument: vi.fn(),
      removeBot: vi.fn(),
      openPreview: vi.fn(),
      fetchDiff: vi.fn(),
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
        seq: 1,
        code: "created",
        text: "Just created · running on MacBook Pro",
        createdAt: 1000,
      },
      {
        kind: "assistant_message",
        id: "a-1",
        botId: "nova",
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
        tasks: [],
        decisionCards: [],
        delegatedAnswers: [],
        proofs: [],
        activeTurn: null,
        deleted: false,
      },
      loading: false,
      failure: null,
      retry: vi.fn(),
      sending: false,
      stopping: false,
      stopTurn: vi.fn(async () => undefined),
      answeringCardId: null,
      previewBusy: false,
      sendMessage,
      answerCard: vi.fn(),
      replyCard: vi.fn(),
      correctDelegated: vi.fn(),
      updateBotAction: vi.fn(),
      updatePolicy: vi.fn(),
      saveDocument: vi.fn(),
      removeBot: vi.fn(),
      openPreview: vi.fn(),
      fetchDiff: vi.fn(),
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
        items: [
          ...createdItems,
          {
            kind: "user_message",
            id: "u-1",
            botId: "nova",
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
    act(() => root.unmount());
  });
});
