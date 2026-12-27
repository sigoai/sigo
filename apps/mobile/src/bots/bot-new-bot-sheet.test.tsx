import { createBotConversationStore } from "@sigo/bots/client";
import {
  type BotConversationItem,
  type BotSummary,
  type CreateBotRequest,
} from "@sigo/bots/contract";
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

    // Without a purchase channel the caller passes no onUpgrade: the lock keeps its reason but offers no upgrade.
    act(() => {
      root.render(
        <NewBotModal
          visible
          computers={[{ id: "local-1", name: "MacBook Pro", online: true }]}
          cloudUsage={undefined}
          existingCount={0}
          onClose={onClose}
          onCreate={vi.fn(async () => undefined)}
        />,
      );
    });
    expect(root.container.queryAll((n) => n.props.testID === "new-bot-upgrade-link")).toHaveLength(
      0,
    );
    expect(JSON.stringify(byTestId(root, "new-bot-runtime-cloud-note").children)).toContain(
      "Not on Free",
    );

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
            conversationId: "nova-cloud",
            seq: 1,
            code: "created",
            text: "Just created · running on the cloud computer",
            createdAt: 1000,
          },
          {
            kind: "assistant_message",
            id: "a-cloud",
            botId: "nova-cloud",
            conversationId: "nova-cloud",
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
});
