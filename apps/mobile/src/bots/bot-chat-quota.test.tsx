import { createBotConversationStore } from "@sigo/bots/client";
import { type BotConversationItem, type BotSummary } from "@sigo/bots/contract";
import { act, createElement, useImperativeHandle, type ReactNode, type Ref } from "react";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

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
  it("builds authenticated in-app Live Preview redeem URLs preserving single-use grant tokens", () => {
    const grant = {
      ok: true as const,
      attemptId: "attempt-41",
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
            conversationId: "bot-cloud",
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
      readOnlySource: "snapshot",
      quotaExhausted: true,
      hasEarlierMessages: true,
      loadingEarlier: false,
      loadEarlierMessages,
      sendMessage: vi.fn(async () => undefined),
      answerCard: vi.fn(),
      replyCard: vi.fn(async () => undefined),
      freshStart: { pending: false, problem: null, waiting: false, reset: vi.fn(), start: vi.fn() },
      updateBotAction: vi.fn(async () => undefined),
      updatePolicy: vi.fn(async () => undefined),
      saveDocument: vi.fn(async () => undefined),
      removeBot: vi.fn(async () => undefined),
      openPreview: vi.fn(),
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

    // The app shell wires neither action today, so the lock card keeps only its explanation.
    act(() => {
      root.render(
        <BotChatScreen
          service={new URL("https://relay.example")}
          environmentId="env-cloud-1"
          environmentName="cloud-1"
          online={false}
          quotaExhausted
          botId="bot-cloud"
          active
          now={2_000}
          onOpenTerminal={vi.fn()}
        />,
      );
    });
    expect(byTestId(root, "bot-chat-quota-lock-card")).toBeDefined();
    for (const id of ["bot-chat-view-plans", "bot-chat-move-local"]) {
      expect(root.container.queryAll((n) => n.props.testID === id)).toHaveLength(0);
    }
    act(() => root.unmount());
  });

  it("says when an answer, a reply, or a live preview from a chat card was not delivered", async () => {
    const card = {
      id: "card-d",
      botId: "bot-cloud",
      conversationId: "bot-cloud",
      kind: "guardrail",
      status: "pending",
      version: 1,
      createdAt: 1_000,
      payload: {
        title: "Merge #12?",
        ruleId: "merge_main",
        ruleLabel: "No unapproved merge to main branch",
        actionCommand: "gh pr merge 12",
      },
    } as never;
    const offline = async () => {
      throw new Error("This Bot conversation is offline.");
    };
    const answerCard = vi.fn(offline);
    const replyCard = vi.fn(offline);
    const openPreview = vi.fn(offline);
    mockConvState.current = {
      state: {
        bot: sampleBot("bot-cloud", {
          name: "Iris",
          runtime: "local",
          status: "active",
        }),
        items: [
          {
            kind: "decision_card",
            id: "i1",
            botId: "bot-cloud",
            conversationId: "bot-cloud",
            seq: 1,
            cardId: "card-d",
            createdAt: 1_000,
          },
        ],
        documents: [],
        outsideConversations: [],
        decisionCards: [card],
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
      readOnlySource: "live",
      quotaExhausted: false,
      hasEarlierMessages: false,
      loadingEarlier: false,
      sendMessage: vi.fn(async () => undefined),
      answerCard,
      replyCard,
      freshStart: { pending: false, problem: null, waiting: false, reset: vi.fn(), start: vi.fn() },
      updateBotAction: vi.fn(async () => undefined),
      updatePolicy: vi.fn(async () => undefined),
      saveDocument: vi.fn(async () => undefined),
      removeBot: vi.fn(async () => undefined),
      openPreview,
    };
    const root = createRoot();
    act(() => {
      root.render(
        <BotChatScreen
          service={new URL("https://relay.example")}
          environmentId="env-mac"
          environmentName="MacBook Pro"
          online
          botId="bot-cloud"
          active
          now={2_000}
          onOpenTerminal={vi.fn()}
        />,
      );
    });
    // Speech stays hidden: this build has no SigoVoiceDictation module.
    expect(root.container.queryAll((n) => n.props.testID === "bot-chat-mic")).toHaveLength(0);

    await act(async () => byTestId(root, "bot-decision-card-card-d-approve").props.onPress());
    expect(byTestId(root, "bot-chat-notice").props.children).toBe(
      "Could not submit decision. Check your connection and try again.",
    );
    act(() => byTestId(root, "bot-decision-card-card-d-reply").props.onPress());
    act(() => byTestId(root, "bot-decision-card-card-d-compose-input").props.onChangeText("Wait"));
    await act(async () =>
      byTestId(root, "bot-decision-card-card-d-compose-submit").props.onPress(),
    );
    expect(byTestId(root, "bot-chat-notice").props.children).toBe(
      "Could not confirm that your reply was sent. Check the chat before sending it again.",
    );
    expect(byTestId(root, "bot-decision-card-card-d-compose-input").props.value).toBe("Wait");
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
          onUpgrade={vi.fn()}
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
});
