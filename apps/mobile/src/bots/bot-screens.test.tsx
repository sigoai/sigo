import { createBotConversationStore } from "@sigo/bots/client";
import { type BotSummary } from "@sigo/bots/contract";
import type { BotListStatus } from "@sigo/bots/headless";
import { act } from "react";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

import { headerSubviews, barItem, stackItemHeader } from "../page-header/testing.ts";
import { botDrafts } from "../terminal-drafts.ts";
import type { AccountBotEntry } from "./bot-rows.ts";
import type { BotConversationActions } from "./use-bot-conversation.ts";

vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) => createElement(name, props);
  return {
    Platform: { OS: "ios", Version: 18 },
    AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    AccessibilityInfo: { announceForAccessibility: vi.fn() },
    Alert: { alert: vi.fn() },
    Linking: { openURL: vi.fn(async () => undefined) },
    View: host("View"),
    Text: host("Text"),
    Pressable: host("Pressable"),
    ScrollView: host("ScrollView"),
    TextInput: host("TextInput"),
    Modal: host("Modal"),
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    KeyboardAvoidingView: host("KeyboardAvoidingView"),
    ActivityIndicator: host("ActivityIndicator"),
    StyleSheet: {
      absoluteFill: {},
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
  const { DegradedNotice } = await import("../ui/patterns/degraded-notice/DegradedNotice.tsx");
  const { Input } = await import("../ui/primitives/input/Input.tsx");
  const { useSheet } = await import("../ui/infra/sheet/useSheet.ts");
  const { unreadLabel } = await import("../ui/primitives/unread-title/UnreadTitle.tsx");
  const host = (name: string) => (props: Record<string, unknown>) =>
    createElement(name, props, props.children as never);
  return {
    BotAvatar,
    BotDecisionCard,
    Button,
    DegradedNotice,
    Input,
    useColumnWidth: () => 390,
    useSheet,
    unreadLabel,
    Icon: host("Icon"),
    Chip: host("Chip"),
    GlassIconButton: host("GlassIconButton"),
    EmptyArt: host("EmptyArt"),
    Spinner: host("Spinner"),
    StateMark: host("StateMark"),
    TitleSwitcher: host("TitleSwitcher"),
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
vi.mock("./chat-apps-row.tsx", () => ({ BotServices: () => null }));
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
vi.mock("./use-bot-conversation.ts", () => ({
  useBotConversation: () => ({ ...mockConvState.current, liveConversation: mockLiveConversation }),
}));

const { deleteBotFromList } = await import("./bot-deletions.ts");
const { BotsListScreen } = await import("./bots-list-screen.tsx");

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
    ownerConversationScope: "main" as const,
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

describe("BotsListScreen (IOSBotsList)", () => {
  it("offers a first Bot only when it is known that there are none", () => {
    const onRetry = vi.fn();
    const root = createRoot();
    const has = (testID: string) =>
      root.container.queryAll((node) => node.props.testID === testID).length > 0;
    const show = (status: BotListStatus) =>
      act(() =>
        root.render(
          <BotsListScreen
            entries={[]}
            now={0}
            status={status}
            onRetry={onRetry}
            onOpenBot={vi.fn()}
            onNewBot={vi.fn()}
          />,
        ),
      );
    for (const status of ["loading", "locked", "failed"] as const) {
      show(status);
      expect(has(`bots-${status}`)).toBe(true);
      expect(has("bots-empty-state")).toBe(false);
    }
    act(() => byTestId(root, "bots-failed-retry").props.onPress());
    show("ready");
    expect(has("bots-empty-state")).toBe(true);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows a Bot that is being deleted, and then that it is gone", async () => {
    const answer = Promise.withResolvers<void>();
    const entry = {
      environmentId: "env-mac",
      environmentName: "Mac",
      online: true,
      bot: sampleBot("iris", { needsYouCount: 1 }),
    };
    const root = createRoot();
    act(() =>
      root.render(
        <BotsListScreen
          entries={[entry]}
          now={0}
          status="ready"
          onRetry={vi.fn()}
          onOpenBot={vi.fn()}
          onNewBot={vi.fn()}
        />,
      ),
    );
    const has = (id: string) => root.container.queryAll((n) => n.props.testID === id).length > 0;
    let done: Promise<void> | undefined;
    act(() => {
      const iris = { environmentId: "env-mac", botId: "iris", name: "Iris" };
      done = deleteBotFromList(iris, () => answer.promise);
    });
    const row = byTestId(root, "bot-row-iris");
    expect(row.props.disabled).toBe(true);
    expect(row.props.accessibilityLabel).toBe("Iris, Deleting\u2026");
    expect(has("row-needs-you")).toBe(false);
    await act(async () => {
      answer.resolve();
      await done;
    });
    expect(byTestId(root, "bots-notice").props.children).toBe("Iris deleted");
    act(() => root.unmount());
  });

  it("moves the mark of a Bot that works, and of no other", () => {
    const root = createRoot();
    const entry = (id: string, change: Partial<BotSummary>, online = true): AccountBotEntry => ({
      environmentId: "env-mac",
      environmentName: "MacBook",
      online,
      bot: sampleBot(id, { needsYouCount: 0, inProgressCount: 1, runtime: "local", ...change }),
    });
    const beats = (id: string) =>
      byTestId(root, `bot-row-${id}`).queryAll((node) => node.props.testID === "bot-avatar-beat");
    act(() =>
      root.render(
        <BotsListScreen
          entries={[
            entry("works", {}),
            entry("asks", { needsYouCount: 1 }),
            entry("rests", { inProgressCount: 0 }),
            entry("away", {}, false),
          ]}
          now={3000}
          status="ready"
          onRetry={vi.fn()}
          onOpenBot={vi.fn()}
          onNewBot={vi.fn()}
        />,
      ),
    );
    expect(["works", "asks", "rests", "away"].map((id) => beats(id).length)).toEqual([1, 0, 0, 0]);
    expect(byTestId(root, "bot-row-works").props.accessibilityLabel).toContain("working");
    act(() => root.unmount());
  });

  it("says by the weight of its name that a conversation of the Bot is not read, with no dot", () => {
    const root = createRoot();
    const entry = (id: string, unread: boolean): AccountBotEntry => ({
      environmentId: "env-mac",
      environmentName: "MacBook",
      online: true,
      bot: sampleBot(id, { unread, needsYouCount: 0 }),
    });
    act(() =>
      root.render(
        <BotsListScreen
          entries={[entry("iris", true), entry("pr", false)]}
          now={3000}
          status="ready"
          onRetry={vi.fn()}
          onOpenBot={vi.fn()}
          onNewBot={vi.fn()}
        />,
      ),
    );
    expect(byTestId(root, "bot-row-name-iris").props.className).toContain("font-bold");
    expect(byTestId(root, "bot-row-iris").props.accessibilityLabel).toContain("Not read");
    expect(byTestId(root, "bot-row-name-pr").props.className).not.toContain("font-bold");
    expect(byTestId(root, "bot-row-pr").props.accessibilityLabel).not.toContain("Not read");
    expect(
      root.container.queryAll((node) => String(node.props.className).includes("bg-status-done")),
    ).toEqual([]);
    act(() => root.unmount());
  });

  it("renders Bot rows with the red dot, and one line of text as its bar", () => {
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
          now={3000}
          status="ready"
          onRetry={vi.fn()}
          onOpenBot={onOpenBot}
          onNewBot={onNewBot}
        />,
      ),
    );

    // The dot is on the mark; a Bot whose computer is away has none.
    const dots = (id: string) =>
      byTestId(root, `bot-row-${id}`).queryAll((n) => n.props.testID === "row-needs-you").length;
    expect([dots("iris"), dots("pr")]).toEqual([1, 0]);

    // Tapping row opens full-screen BotConversation.
    act(() => byTestId(root, "bot-row-iris").props.onPress());
    expect(onOpenBot).toHaveBeenCalledWith({ environmentId: "env-cloud", botId: "iris" });

    // One line of text at the left of the pinned bar and no large title (rule T7).
    const header = stackItemHeader(root.container);
    expect(header).toMatchObject({ hidden: false, title: "", largeTitle: false });
    const [leading] = headerSubviews(header, "ScreenStackHeaderLeftView");
    expect(leading?.props).toMatchObject({ children: { props: { title: "Bots" } } });
    const newBot = barItem(header, "New Bot");
    expect(newBot).toMatchObject({ type: "button", icon: { type: "sfSymbol", name: "plus" } });
    expect(header.headerRightBarButtonItems).toHaveLength(1);
    expect(root.container.queryAll((n) => n.props.testID === "bots-new-button")).toHaveLength(0);
    expect(byTestId(root, "bots-list-screen").props.contentInsetAdjustmentBehavior).toBe(
      "automatic",
    );
    act(() => {
      if (newBot?.type === "button") newBot.onPress();
    });
    expect(onNewBot).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });
});
