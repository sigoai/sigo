import { createBotConversationStore } from "@sigo/bots/client";
import {
  type BotConversationItem,
  type BotDecisionCardView,
  type BotSummary,
} from "@sigo/bots/contract";
import type { BotListStatus } from "@sigo/bots/headless";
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

import { barItem, headerSubviews, stackItemHeader } from "../page-header/testing.ts";
import { botDrafts } from "../terminal-drafts.ts";
import type { AccountBotEntry } from "./bot-preferences.ts";
import type { BotConversationActions } from "./use-bot-conversation.ts";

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
  const { DegradedNotice } = await import("../ui/patterns/degraded-notice/DegradedNotice.tsx");
  const { Input } = await import("../ui/primitives/input/Input.tsx");
  const { useSheet } = await import("../ui/infra/sheet/useSheet.ts");
  const host = (name: string) => (props: Record<string, unknown>) =>
    createElement(name, props, props.children as never);
  return {
    BotAvatar,
    BotDecisionCard,
    Button,
    DegradedNotice,
    Input,
    useSheet,
    Icon: host("Icon"),
    Chip: host("Chip"),
    GlassIconButton: host("GlassIconButton"),
    SwipeActions: host("SwipeActions"),
    Callout: host("Callout"),
    EmptyState: host("EmptyState"),
    ListEmpty: host("ListEmpty"),
    LoadingPanel: host("LoadingPanel"),
    SkeletonList: host("SkeletonList"),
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
vi.mock("./bot-connectors-section.tsx", () => ({ BotConnectorsSection: () => null }));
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
const { BotDecisionScreen } = await import("./bot-decision-screen.tsx");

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
  it("offers a first Bot only when it is known that there are none", () => {
    const onRetry = vi.fn();
    const root = createRoot();
    const has = (testID: string) =>
      root.container.queryAll((node) => node.props.testID === testID).length > 0;
    const show = (status: BotListStatus, sidebar: boolean) => {
      const shared = { entries: [], prefs: { muted: [], pinned: [] }, now: 0, status, onRetry };
      act(() =>
        root.render(
          sidebar ? (
            <BotsSidebarSection
              {...shared}
              selected={undefined}
              onSelectBot={vi.fn()}
              onNewBot={vi.fn()}
            />
          ) : (
            <BotsListScreen
              {...shared}
              onOpenBot={vi.fn()}
              onNewBot={vi.fn()}
              onToggleMute={vi.fn()}
              onTogglePin={vi.fn()}
            />
          ),
        ),
      );
    };
    for (const [sidebar, empty] of [
      [false, "bots-empty-state"],
      [true, "sidebar-bots-empty"],
    ] as const) {
      for (const status of ["loading", "locked", "failed"] as const) {
        show(status, sidebar);
        expect(has(`bots-${status}`)).toBe(true);
        expect(has(empty)).toBe(false);
      }
      act(() => byTestId(root, "bots-failed-retry").props.onPress());
      show("ready", sidebar);
      expect(has(empty)).toBe(true);
    }
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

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
          status="ready"
          onRetry={vi.fn()}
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
          status="ready"
          onRetry={vi.fn()}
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
    const terminalRef = { environmentId: "env-cloud", coreId: "core-1", address: "p1" };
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
    expect(onOpenTerminal).toHaveBeenCalledWith({
      environmentId: "env-cloud",
      coreId: "core-1",
      terminalId: "p1",
    });
    act(() => title.unmount());
    act(() => root.unmount());
  });
});
