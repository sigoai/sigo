import { createBotConversationStore } from "@sigo/bots/client";
import { BOT_IDEAS, type BotConversationItem } from "@sigo/bots/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PageStack } from "../page-header/page-stack.tsx";
import { barItem, headerSubviews, stackItemHeader } from "../page-header/testing.ts";
import { botDrafts } from "../terminal-drafts.ts";
import {
  botConversation,
  native,
  sampleBot,
  type FakeConversation,
  botRoutes,
} from "../test/bot-chat.tsx";
import { byTestID, press, render, shows, textOf } from "../test/chat-harness.ts";
import { SheetPresenceProvider } from "../ui/infra/sheet-presence/SheetPresenceProvider.tsx";

vi.mock("react-native", async () => (await import("../test/bot-chat.tsx")).reactNativeMock());
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", async () => (await import("../test/bot-chat.tsx")).svgMock());
vi.mock("react-native-safe-area-context", async () =>
  (await import("../test/bot-chat.tsx")).safeAreaMock(),
);
vi.mock("@expo/dom-webview", () => ({ DomWebView: "DomWebView" }));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone", kind: "phone" }),
}));
vi.mock("../ui/patterns/menu/Menu.tsx", () => ({ Menu: "Menu" }));
vi.mock("../ui/index.ts", async () => ({
  ...(await (await import("../test/bot-chat.tsx")).uiMock()),
  Sheet: (await import("../ui/infra/sheet/Sheet.tsx")).Sheet,
}));
vi.mock("./use-discovery-refresh.ts", () => ({
  useDiscoveryRefreshOnForeground: () => undefined,
}));
vi.mock("./bot-lend-cards.tsx", () => ({
  BotLendCards: () => null,
  useBotLend: () => ({ proposal: undefined }),
}));
vi.mock("./connectors/use-connector-cards.tsx", () => ({
  useConnectorCards: () => ({ render: () => null, sheet: null }),
}));
vi.mock("./chat-apps-page.tsx", () => ({
  ChatAppsPage: "ChatAppsPage",
  ChatAppsRow: "ChatAppsRow",
}));
vi.mock("./bot-home-settings.tsx", () => ({
  BotHomeSettings: "BotHomeSettings",
}));
vi.mock("./bot-model-section.tsx", () => ({
  BotModelSection: "BotModelSection",
  useCodingPlanSignIn: () => ({ pending: false, start: vi.fn() }),
}));

const conversation = vi.hoisted(() => ({ current: undefined as unknown as FakeConversation }));
const live = createBotConversationStore("iris");
vi.mock("./use-bot-conversation.ts", () => ({
  useBotConversation: () => ({ ...conversation.current, liveConversation: live }),
}));

const { BotChatScreen } = await import("./bot-chat-screen.tsx");
const { BotOutsideConversation } = await import("./bot-outside-conversation.tsx");
const { MobileScreenStack } = await import("../mobile-stack.tsx");

afterEach(() => {
  botDrafts.clearAll();
  live.reset();
  vi.clearAllMocks();
});

const queries = createTestQueryClient();
const chat = (props: Partial<Parameters<typeof BotChatScreen>[0]> = {}) => (
  <QueryClientProvider client={queries}>
    <SheetPresenceProvider>
      <BotChatScreen
        service={new URL("https://relay.example")}
        environmentId="env-mac"
        environmentName="MacBook Pro"
        online
        botId="iris"
        active
        now={3000}
        routes={botRoutes()}
        onOpenTerminal={vi.fn()}
        {...props}
      />
    </SheetPresenceProvider>
  </QueryClientProvider>
);

const CREATED: readonly BotConversationItem[] = [
  {
    kind: "system_notice",
    id: "n-1",
    botId: "iris",
    conversationId: "iris",
    seq: 1,
    code: "created",
    text: "Just created \u00b7 running on MacBook Pro",
    createdAt: 1000,
  },
  {
    kind: "assistant_message",
    id: "a-1",
    botId: "iris",
    conversationId: "iris",
    turnId: "t-open",
    seq: 2,
    parts: [{ id: "reply", kind: "text", text: "I am Iris. What should I take on?" }],
    createdAt: 1000,
  },
];

describe("BotChatScreen (IOSBotChat), who this is", () => {
  it("names the Bot and its computer in the native bar behind the system back button, and keeps an unsent draft when it is mounted again", () => {
    conversation.current = botConversation({
      state: { bot: sampleBot({ runtime: "cloud" }), items: CREATED.slice(1) },
      hasEarlierMessages: true,
    });
    // Pushed on the narrow native stack from Inbox: the system back button is titled by the hidden Inbox root header.
    const first = render(
      <MobileScreenStack
        root={null}
        rootTitle="Inbox"
        rootSafeArea={false}
        screens={[{ key: "bot-iris", header: { title: "Bot" }, content: chat() }]}
        onDismiss={vi.fn()}
      />,
    );
    expect(stackItemHeader(first.container, "root")).toEqual({ hidden: true, title: "Inbox" });
    const header = stackItemHeader(first.container, "bot-iris");
    expect(header).toMatchObject({ hidden: false, title: "", largeTitle: false });
    expect(header.hideBackButton).toBeUndefined();
    const timeline = byTestID(first, "bot-chat-timeline");
    expect(timeline.props.inverted).toBe(true);
    expect(timeline.props.contentInsetAdjustmentBehavior).toBe("never");
    const [screenItem] = first.container.queryAll(
      (node) => node.type === "ScreenStackItem" && node.props.screenId === "bot-iris",
    );
    act(() => screenItem?.props.onHeaderHeightChange({ nativeEvent: { headerHeight: 96 } }));
    expect(byTestID(first, "bot-chat-timeline").props.contentContainerStyle).toMatchObject({
      paddingTop: 24,
      paddingBottom: 104,
    });
    expect(byTestID(first, "bot-chat-timeline").props.scrollIndicatorInsets).toEqual({
      bottom: 96,
    });
    // At the left, beside the system back button (decision 0234).
    const [titleView] = headerSubviews(header, "ScreenStackHeaderLeftView");
    const title = createRoot({ textComponentTypes: ["Text"] });
    act(() => title.render((titleView?.props as { children: ReactElement }).children));
    expect(byTestID(title, "bot-chat-title").props.accessibilityLabel).toBe("Iris, Cloud computer");
    act(() => title.unmount());

    // An unsent draft is there again when the page is.
    act(() => byTestID(first, "chat-field-input").props.onChangeText("Keep this bot draft"));
    act(() => first.unmount());
    const again = render(chat());
    expect(byTestID(again, "chat-field-input").props.value).toBe("Keep this bot draft");
    act(() => again.unmount());
  });

  it("gives the bar a scroll view that is not flipped, so iOS softens the text under the bar and not above the message field", () => {
    conversation.current = botConversation({
      state: { bot: sampleBot(), items: CREATED.slice(1) },
      hasEarlierMessages: true,
    });
    const outside = (
      <BotOutsideConversation
        bot={sampleBot()}
        outside={{
          id: "outside",
          title: "The export times out",
          sourceLabel: "#eng (Telegram)",
          lastActivityAt: 1000,
          ended: false,
          working: false,
        }}
        transcript={{ items: [], activeTurn: null, compactedThroughSeq: 0 }}
        offline={false}
        now={3000}
        onStop={vi.fn()}
        stopping={false}
        notStopped={false}
        onFresh={vi.fn()}
      />
    );
    for (const page of [chat(), outside]) {
      const root = render(page);
      const [first, list] = root.container.queryAll(
        ({ type }) => type === "ScrollView" || type === "FlatList",
      );
      expect(first?.type).toBe("ScrollView");
      // It leaves scrolling, the status bar and the keyboard to the list in it.
      expect(first?.props).toMatchObject({
        scrollEnabled: false,
        scrollsToTop: false,
        keyboardShouldPersistTaps: "always",
      });
      expect(list?.props.inverted).toBe(true);
      act(() => root.unmount());
    }
  });

  it("leaves navigation out of a deleted Bot's page: the pinned native bar owns back (SIGO-664)", () => {
    conversation.current = botConversation({
      state: { deleted: true },
      failure: {
        kind: "not_found",
        title: "Bot is no longer available",
        description: "This Bot could not be found on its Computer.",
        retryable: false,
      },
    });
    const root = render(chat());
    expect(textOf(root.container)).toContain("Bot is no longer available");
    expect(root.container.queryAll((n) => typeof n.props.onPress === "function")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("asks what a new Bot should do, and writes the idea that is tapped where it can be changed", async () => {
    conversation.current = botConversation({
      state: { bot: sampleBot({ responsibility: "" }), items: CREATED },
    });
    const { say: sendMessage } = conversation.current.outgoing;
    const root = render(chat());
    expect(textOf(byTestID(root, "bot-first-page"))).toContain("What should Iris do?");
    expect(shows(root, "bot-chat-timeline")).toBe(false);
    const field = () => byTestID(root, "chat-field-input").props;
    act(() => field().onChangeText("My own words"));
    await press(root, BOT_IDEAS[0] ?? "");
    expect(field().value).toBe("My own words");
    act(() => field().onChangeText(""));
    await press(root, BOT_IDEAS[0] ?? "");
    expect(field().value).toBe(BOT_IDEAS[0]);
    expect(native.focus).toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it("says that it starts fresh, until the next message", async () => {
    const inBar = () => (
      <PageStack screenId="bot-iris" header={{ title: "Bot" }}>
        {chat()}
      </PageStack>
    );
    const said: BotConversationItem = {
      kind: "user_message",
      source: { kind: "chat_account", label: "\u05d0\u05d1 (Chat)" },
      id: "u-1",
      botId: "iris",
      conversationId: "iris",
      seq: 3,
      turnId: "t-1",
      text: "Go on",
      steered: false,
      createdAt: 2000,
    };
    conversation.current = botConversation({ state: { items: [...CREATED, said] } });
    const root = render(inBar());
    // The name of the app comes from outside, so its direction stays its own.
    expect(textOf(root.container)).toContain("via \u2068\u05d0\u05d1 (Chat)\u2069");
    const more = barItem(stackItemHeader(root.container, "bot-iris"), "Tasks, About and Settings");
    await act(async () => (more?.type === "button" ? more.onPress() : undefined));
    act(() => byTestID(root, "bot-home-tab-settings").props.onPress());
    const [settings] = root.container.queryAll(({ type }) => type === "BotHomeSettings");
    await act(async () => settings?.props["onFreshStarted"]());
    expect(textOf(byTestID(root, "bot-chat-fresh-notice"))).toContain(
      "Iris starts fresh with your next message.",
    );
    const bot = sampleBot();
    conversation.current = botConversation({
      state: { bot: { ...bot, lastMessageSeq: bot.lastMessageSeq + 1 }, items: [said] },
    });
    act(() => root.render(inBar()));
    expect(shows(root, "bot-chat-fresh-notice")).toBe(false);
    act(() => root.unmount());
  });
});
