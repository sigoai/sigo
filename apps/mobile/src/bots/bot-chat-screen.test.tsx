import { createBotConversationStore } from "@sigo/bots/client";
import type { BotConversationItem } from "@sigo/bots/contract";
import { DOMAIN_CODES, DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { AccessibilityInfo } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { VoiceDictationBackend } from "../dictation/voice-dictation.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { barItem, stackItemHeader } from "../page-header/testing.ts";
import { botHomeTabStore } from "../storage/preferences-storage.ts";
import { botDrafts } from "../terminal-drafts.ts";
import {
  botConversation,
  native,
  sampleBot,
  type FakeConversation,
  botRoutes,
} from "../test/bot-chat.tsx";
import { byTestID, press, render, shows, textOf } from "../test/chat-harness.ts";
import { nativeSheetFake } from "../test/trueSheetFake.ts";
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

afterEach(() => {
  botDrafts.clearAll();
  botHomeTabStore.setState("about");
  live.reset();
  vi.clearAllMocks();
});

type Props = Parameters<typeof BotChatScreen>[0];

const queries = createTestQueryClient();
const chat = (props: Partial<Props> = {}) => (
  <QueryClientProvider client={queries}>
    <SheetPresenceProvider>
      <PageStack screenId="bot-iris" header={{ title: "Bot", hideBackButton: true }}>
        <BotChatScreen
          service={new URL("https://relay.example")}
          environmentId="env-mac"
          environmentName="MacBook"
          online
          botId="iris"
          active
          now={3000}
          routes={botRoutes()}
          onOpenTerminal={vi.fn()}
          {...props}
        />
      </PageStack>
    </SheetPresenceProvider>
  </QueryClientProvider>
);

/** Opens the chat; `show` draws what the conversation became. */
function open(first: Parameters<typeof botConversation>[0] = {}, props?: Partial<Props>) {
  conversation.current = botConversation(first);
  const root = render(chat(props));
  return {
    root,
    conversation: conversation.current,
    show(next: Parameters<typeof botConversation>[0], more?: Partial<Props>) {
      conversation.current = botConversation(next);
      act(() => root.render(chat({ ...props, ...more })));
    },
  };
}

type Root = ReturnType<typeof render>;
const type = (root: Root, text: string) =>
  act(() => void byTestID(root, "chat-field-input").props.onChangeText(text));
const field = (root: Root) => byTestID(root, "chat-field-input").props;

const history: BotConversationItem = {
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
};

const mine: BotConversationItem = {
  kind: "user_message",
  id: "ask",
  seq: 9,
  botId: "iris",
  conversationId: "iris",
  turnId: "t1",
  text: "Look at the payout",
  createdAt: 2000,
  source: { kind: "trusted_device" },
};
const answering = { conversationId: "iris", turnId: "t1", startedAt: 2000, parts: [] };

/** The live store says that the Bot writes an answer. */
function startLiveTurn() {
  live.apply({
    kind: "snapshot",
    revision: 1,
    environmentId: "env-mac",
    bots: [sampleBot()],
    conversation: {
      bot: sampleBot(),
      decisionCards: [],
      documents: [],
      outsideConversations: [],
      conversations: [],
      activeTurns: [
        {
          conversationId: "iris",
          turnId: "t1",
          startedAt: 2000,
          parts: [
            { id: "status", kind: "status", status: "thinking" },
            { id: "reply", kind: "text", text: "**Streaming reply" },
          ],
        },
      ],
    },
  });
}

describe("BotChatScreen (IOSBotChat), the conversation", () => {
  it("draws safe links, scrolls wide parts sideways and fetches nothing", () => {
    const { root } = open({ state: { items: [history] } });
    const message = byTestID(root, "bot-msg-assistant-2");
    expect(
      message
        .queryAll((node) => node.props.accessibilityRole === "link")
        .map((node) => textOf(node)),
    ).toEqual(["Website", "Mail"]);
    expect(
      message
        .queryAll((node) => node.type === "ScrollView" && node.props.horizontal)
        .map((node) => node.props.accessibilityLabel),
    ).toEqual(["Table", "Code"]);
    // A picture and an HTML tag are words here: nothing is loaded.
    expect(message.queryAll((node) => node.props.source !== undefined)).toEqual([]);
    expect(textOf(message)).toContain("No fetch <img src=");
    act(() => root.unmount());
  });

  it("virtualizes newest-first and offers the way back to the end once the person scrolled up", () => {
    const earlier: BotConversationItem = {
      ...history,
      id: "assistant-t-old",
      turnId: "t-old",
      seq: 1,
      createdAt: 1000,
    };
    const { root } = open({ state: { items: [earlier, history] } });
    const scrollTo = (y: number, contentHeight = 1100, viewport = 300) => ({
      nativeEvent: {
        contentOffset: { y },
        contentSize: { height: contentHeight },
        layoutMeasurement: { height: viewport },
      },
    });
    const timeline = () => byTestID(root, "bot-chat-timeline");
    expect(shows(root, "chat-jump")).toBe(false);
    expect(timeline().props.inverted).toBe(true);
    expect((timeline().props.data as readonly { id: string }[]).map(({ id }) => id)).toEqual([
      history.id,
      earlier.id,
    ]);
    expect(timeline().props.maintainVisibleContentPosition).toEqual({
      minIndexForVisible: 1,
      autoscrollToTopThreshold: 100_000,
    });
    expect(timeline().props.removeClippedSubviews).toBe(false);
    expect(timeline().props.windowSize).toBe(9);
    expect(timeline().props.initialNumToRender).toBe(12);

    // In an inverted list, y = 0 is the visual bottom and scrolling up increases y.
    act(() => {
      const list = timeline();
      list.props.onScrollBeginDrag(scrollTo(0));
      list.props.onScroll(scrollTo(60));
    });
    expect(shows(root, "chat-jump")).toBe(true);
    expect(timeline().props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 1 });

    act(() => {
      // The finger is up: programmatic or layout scroll events must not resume following.
      const list = timeline();
      list.props.onScrollEndDrag(scrollTo(60));
      list.props.onScroll(scrollTo(0));
    });
    expect(shows(root, "chat-jump")).toBe(true);
    act(() => byTestID(root, "chat-jump").props.onPress());
    expect(native.scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
    expect(shows(root, "chat-jump")).toBe(false);
    act(() => root.unmount());
  });

  it("detaches on a fast upward flick and re-attaches when momentum returns to the bottom", () => {
    const { root } = open({ state: { items: [history] } });
    const scrollTo = (y: number) => ({
      nativeEvent: {
        contentOffset: { y },
        contentSize: { height: 1100 },
        layoutMeasurement: { height: 300 },
      },
    });
    const timeline = () => byTestID(root, "bot-chat-timeline");

    // A fast upward flick can lift before y > 2 and cross the threshold at momentum begin.
    act(() => {
      const list = timeline();
      list.props.onScrollBeginDrag(scrollTo(0));
      list.props.onScrollEndDrag(scrollTo(1));
      list.props.onMomentumScrollBegin(scrollTo(80));
    });
    expect(shows(root, "chat-jump")).toBe(true);
    expect(native.scrollToOffset).not.toHaveBeenCalled();

    // Scrolling back down to y <= 2 re-attaches to latest and hides the jump button.
    act(() => {
      const list = timeline();
      list.props.onScrollBeginDrag(scrollTo(80));
      list.props.onScroll(scrollTo(20));
      list.props.onScrollEndDrag(scrollTo(10));
      list.props.onMomentumScrollBegin(scrollTo(8));
      list.props.onMomentumScrollEnd(scrollTo(0));
    });
    expect(shows(root, "chat-jump")).toBe(false);
    act(() => root.unmount());
  });

  it("says under the newest message what the Bot does, until its reply is being written", () => {
    startLiveTurn();
    const { root } = open({ state: { items: [history, mine], activeTurn: answering } });
    expect(byTestID(root, "bot-activity-toggle-t1").props.accessibilityLabel).toBe(
      "Thinking\u2026",
    );
    act(() =>
      live.apply({
        kind: "part_started",
        revision: 2,
        botId: "iris",
        conversationId: "iris",
        turnId: "t1",
        startedAt: 2000,
        part: { kind: "status", id: "status", status: "writing" },
      }),
    );
    expect(shows(root, "bot-activity-toggle-t1")).toBe(false);
    expect(shows(root, "bot-chat-streaming")).toBe(true);
    act(() => root.unmount());
  });

  it("shows a message from the moment it leaves, once, and takes it back when it was not sent", async () => {
    const sent = Promise.withResolvers<undefined>();
    const sendMessage = vi.fn(() => sent.promise);
    const { root, show } = open({ state: { items: [history] }, sendMessage });
    const said = () =>
      root.container
        .queryAll((node) => String(node.props.testID).startsWith("bot-msg-user-"))
        .map(textOf);
    type(root, "Look at the payout");
    await press(root, "Send");
    expect(said()).toEqual(["Look at the payout"]);
    expect(field(root).value).toBe("");

    // The computer has it before it said so.
    show({ state: { items: [history, mine] }, sendMessage });
    expect(said()).toEqual(["Look at the payout"]);
    show({ state: { items: [history] }, sendMessage });
    await act(async () => sent.reject(new Error("offline")));
    expect(said()).toEqual([]);
    expect(field(root).value).toBe("Look at the payout");
    act(() => root.unmount());
  });

  it("shows an answer while it is written, with what the Bot does", () => {
    startLiveTurn();
    const { root } = open({ state: { items: [history], activeTurn: answering } });
    const said = () => textOf(byTestID(root, "bot-chat-streaming"));
    expect(said()).toContain("Streaming reply");

    const toggle = () => byTestID(root, "bot-activity-toggle-t1");
    expect(toggle().props.accessibilityLabel).toBe("Thinking\u2026");
    expect(toggle().props.accessibilityState).toEqual({ expanded: false });
    act(() => toggle().props.onPress());
    expect(toggle().props.accessibilityState).toEqual({ expanded: true });
    expect(shows(root, "bot-activity-entries-t1")).toBe(false);
    act(() =>
      live.apply({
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
      }),
    );
    expect(textOf(byTestID(root, "bot-activity-entries-t1"))).toContain("Review the source.");

    const reply = { botId: "iris", conversationId: "iris", turnId: "t1", partId: "reply" } as const;
    act(() => {
      live.apply({ kind: "part_reset", revision: 2, ...reply });
      live.apply({
        kind: "part_delta",
        revision: 3,
        ...reply,
        offset: 0,
        delta: "**Retried reply**",
      });
    });
    expect(said()).toContain("Retried reply");
    act(() =>
      live.apply({
        kind: "part_completed",
        revision: 4,
        botId: "iris",
        conversationId: "iris",
        turnId: "t1",
        part: { id: "reply", kind: "text", text: "**Retried reply** **Final**" },
      }),
    );
    expect(said()).toContain("Final");
    act(() => root.unmount());
  });

  it("says an answer that came while it was away once, and that a turn was stopped", () => {
    startLiveTurn();
    const { root } = open({
      state: {
        items: [
          history,
          {
            kind: "system_notice",
            id: "notice-2",
            botId: "iris",
            conversationId: "iris",
            seq: 3,
            code: "stopped",
            text: "Stopped",
            createdAt: 3000,
          },
        ],
      },
    });
    expect(textOf(byTestID(root, "bot-turn-stopped"))).toBe("Stopped");
    const announce = vi.mocked(AccessibilityInfo.announceForAccessibility);
    expect(announce).not.toHaveBeenCalled();
    const reconnect = {
      kind: "snapshot",
      revision: 5,
      environmentId: "env-mac",
      bots: [sampleBot()],
      conversation: {
        bot: sampleBot(),
        activeTurns: [],
        conversations: [],
        documents: [],
        outsideConversations: [],
        decisionCards: [],
      },
    } as const;
    // The snapshot holds no items: the answer comes with the read of the conversation that follows.
    const answer = {
      kind: "assistant_message",
      id: "assistant-t1",
      botId: "iris",
      conversationId: "iris",
      turnId: "t1",
      seq: 3,
      parts: [{ id: "reply", kind: "text", text: "Finished while disconnected" }],
      createdAt: 3000,
    } as const;
    act(() => {
      live.disconnect();
      live.apply(reconnect);
      live.load("iris", [answer]);
      live.apply(reconnect);
      live.load("iris", [answer]);
    });
    expect(announce).toHaveBeenCalledExactlyOnceWith("Finished while disconnected");
    act(() => root.unmount());
  });

  it("keeps an answer that the Bot gave before Local Tasks readable in what it did", () => {
    const { root } = open({
      state: {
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
          history,
        ],
      },
    });
    act(() => byTestID(root, "bot-activity-toggle-act-1").props.onPress());
    expect(textOf(byTestID(root, "bot-activity-entries-act-1"))).toContain(
      "Answered automatically: Use PostgreSQL index concurrently",
    );
    act(() => root.unmount());
  });

  it("is a chat from the first frame, and says so when the wait gets long", () => {
    vi.useFakeTimers();
    const loading = { state: { bot: undefined }, loading: true, readOnlySource: "live" } as const;
    const { root, show } = open(loading, { botName: "Iris" });
    const bones = () => byTestID(root, "bot-chat-loading").children.length;
    try {
      // From a notification only the name is known.
      expect(stackItemHeader(root.container, "bot-iris").title).toBe("Iris");
      const retry = vi.fn();
      show({ ...loading, listedBot: sampleBot(), retry });
      expect(shows(root, "bot-chat-timeline")).toBe(false);
      expect(shows(root, "bot-first-page")).toBe(false);
      expect(shows(root, "bot-chat-connecting")).toBe(false);
      expect(bones()).toBe(0);
      act(() => vi.advanceTimersByTime(300));
      expect(bones()).toBe(1);

      // A draft can be written, and waits for the chat.
      expect(field(root).placeholder).toBe("Message Iris");
      type(root, "Hello");
      expect(byTestID(root, "chat-field-send").props.disabled).toBe(true);

      act(() => vi.advanceTimersByTime(7_700));
      act(() => byTestID(root, "bot-chat-loading-retry").props.onPress());
      expect(retry).toHaveBeenCalledOnce();
      expect(shows(root, "bot-chat-loading-slow")).toBe(false);
      expect(field(root).value).toBe("Hello");
    } finally {
      act(() => root.unmount());
      vi.useRealTimers();
    }
  });
});

describe("BotChatScreen (IOSBotChat), the message field", () => {
  it("stops the answer, and says when that did not work", async () => {
    const stopTurn = vi.fn(async () => {
      throw new Error("Stop didn't take effect: the Bot is still working. Try again.");
    });
    const writing = { state: { items: [history], activeTurn: answering }, stopTurn };
    const { root, show } = open(writing);
    await press(root, "Stop");
    expect(stopTurn).toHaveBeenCalledExactlyOnceWith("t1");
    expect(textOf(byTestID(root, "chat-problem"))).toMatch(/Stop didn't take effect/);

    show({ ...writing, stopping: true });
    expect(shows(root, "chat-field-stop")).toBe(false);
    expect(byTestID(root, "chat-field-send").props).toMatchObject({
      accessibilityLabel: "Stopping",
      disabled: true,
    });
    act(() => root.unmount());
  });

  it("writes what was said into the field, and sends it only when asked", async () => {
    const voiceBackend: VoiceDictationBackend = {
      isAvailable: () => true,
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => "Also open a task for Chrome"),
      cancel: vi.fn(async () => undefined),
    };
    const { root, conversation: conv } = open({ state: { items: [history] } }, { voiceBackend });
    // Nothing is written, so it is in the place of Send (decision 0234).
    expect(shows(root, "chat-field-send")).toBe(false);
    const mic = () => byTestID(root, "bot-chat-mic").props;
    const hint = () => textOf(byTestID(root, "bot-voice-recording-hint"));
    await act(async () => mic().onPressIn({ nativeEvent: { pageY: 500 } }));
    expect(hint()).toBe("Let go to write it down. Slide up to drop it.");
    act(() => mic().onResponderMove({ nativeEvent: { pageY: 300 } }));
    expect(hint()).toBe("Let go to drop it");
    act(() => mic().onResponderMove({ nativeEvent: { pageY: 500 } }));
    await act(async () => mic().onPressOut());
    expect(conv.sendMessage).not.toHaveBeenCalled();
    expect(field(root).value).toBe("Also open a task for Chrome");
    expect(shows(root, "bot-voice-transcribed-hint")).toBe(true);
    expect(shows(root, "bot-chat-mic")).toBe(true);
    expect(shows(root, "chat-field-send")).toBe(true);

    await press(root, "Send");
    expect(conv.sendMessage).toHaveBeenCalledExactlyOnceWith({
      text: "Also open a task for Chrome",
    });
    expect(shows(root, "bot-voice-transcribed-hint")).toBe(false);
    act(() => root.unmount());
  });

  it("says that a computer is offline only when it is, and sends once it is connected", async () => {
    const saved = { state: { items: [history] }, readOnlySource: "snapshot" } as const;
    const { root, show } = open(saved, { online: false, decision: "task:t1:r2" });
    const cannotCheck = "Computer offline. Reconnect to check this decision.";
    expect(shows(root, "bot-chat-offline")).toBe(true);
    expect(textOf(root.container)).toContain(cannotCheck);
    expect(shows(root, "bot-chat-connecting")).toBe(false);

    show(saved, { online: true });
    expect(shows(root, "bot-chat-offline")).toBe(false);
    expect(textOf(root.container)).not.toContain(cannotCheck);
    expect(textOf(byTestID(root, "bot-chat-connecting"))).toBe("Connecting to MacBook\u2026");
    type(root, "Hello");
    expect(byTestID(root, "chat-field-send").props.disabled).toBe(true);

    show({ ...saved, readOnlySource: "live" }, { online: true });
    expect(shows(root, "bot-chat-connecting")).toBe(false);
    await press(root, "Send");
    expect(conversation.current.sendMessage).toHaveBeenCalledExactlyOnceWith({
      text: "Hello",
    });
    expect(field(root).value).toBe("");
    act(() => root.unmount());
  });

  it("returns a failed message ahead of the newer draft", async () => {
    const failed = Promise.withResolvers<void>();
    const sendMessage = vi.fn(() => failed.promise);
    const { root } = open({ state: { items: [history] }, sendMessage });
    try {
      type(root, "First question");
      await press(root, "Send");
      expect(sendMessage).toHaveBeenCalledOnce();
      type(root, "Second question");
      await act(async () => failed.reject(new Error("Offline")));
      expect(field(root).value).toBe("First question\nSecond question");
    } finally {
      act(() => root.unmount());
    }
  });

  it("gives a message back with the reason when it was not sent", async () => {
    const sendMessage = vi.fn(async () => {
      throw new Error("Offline");
    });
    const { root } = open({ state: { items: [history] }, sendMessage });
    type(root, "Hello");
    await press(root, "Send");
    expect(field(root).value).toBe("Hello");
    expect(textOf(byTestID(root, "chat-problem"))).toBe(
      "Not sent. Check your connection and try again.",
    );
    act(() => root.unmount());
  });

  it("gives a message back without a word of its own when the model is not ready: the card says why", async () => {
    const { root } = open({
      state: { items: [history] },
      sendMessage: vi.fn(async () => {
        throw new DaemonRpcError(
          StatusCode.FAILED_PRECONDITION,
          DOMAIN_CODES.MODEL_NOT_READY,
          "Model is not ready",
        );
      }),
    });
    type(root, "Hello");
    await press(root, "Send");
    expect(field(root).value).toBe("Hello");
    expect(shows(root, "chat-problem")).toBe(false);
    act(() => root.unmount());
  });
});

describe("BotChatScreen (IOSBotChat), Tasks, About and Settings behind the bar button", () => {
  function pressMore(root: Root) {
    const more = barItem(stackItemHeader(root.container, "bot-iris"), "Tasks, About and Settings");
    if (more?.type !== "button") throw new Error("No button");
    act(() => more.onPress());
  }

  it("opens them in a sheet, and leads from an empty list back to the message field", async () => {
    const { root } = open({ state: { items: [history] } });
    expect(shows(root, "bot-home")).toBe(false);
    await act(async () => pressMore(root));
    expect(shows(root, "bot-home-about")).toBe(true);
    await press(root, "Tasks");
    await press(root, "Write to Iris");
    expect(native.focus).toHaveBeenCalledOnce();
    expect(shows(root, "bot-home")).toBe(false);
    await act(async () => pressMore(root));
    expect(shows(root, "bot-home-about")).toBe(false);
    await press(root, "Write to Iris");
    act(() => root.unmount());
  });

  it("opens Memory from a remembered line and undoes only that line", async () => {
    const { root, conversation: conv } = open({
      state: {
        items: [
          {
            kind: "activity_summary",
            id: "activity",
            botId: "iris",
            conversationId: "iris",
            seq: 1,
            turnId: "t",
            label: "Worked for 4s",
            durationMs: 4000,
            createdAt: 1,
            entries: [
              {
                kind: "memory_receipt",
                id: "receipt",
                summary: "Updated MEMORY.md",
                addedLine: "- Use pnpm",
                createdAt: 1,
              },
            ],
          },
        ],
        documents: [
          {
            kind: "memory",
            fileName: "MEMORY.md",
            content: "# Memory\n- Keep this\n- Use pnpm\n",
            updatedAt: 1,
            updatedBy: "bot",
          },
        ],
      },
    });
    await press(root, "Remembered: Use pnpm");
    expect(shows(root, "bot-doc-memory")).toBe(true);
    await act(async () => nativeSheetFake.sheet("bot-home-sheet").userDismiss());
    await press(root, "Undo: forget Use pnpm");
    expect(conv.saveDocument).toHaveBeenCalledExactlyOnceWith("memory", "# Memory\n- Keep this\n");
    act(() => root.unmount());
  });

  it("leaves before the computer has answered, and throws the draft away with the Bot", async () => {
    const onDeleted = vi.fn();
    const { root, conversation: conv } = open({ state: { items: [history] } }, { onDeleted });
    const answer = Promise.withResolvers<undefined>();
    vi.mocked(conv.removeBot).mockReturnValueOnce(answer.promise);
    type(root, "Hello");
    await act(async () => pressMore(root));
    await press(root, "Settings");
    const [settings] = root.container.queryAll((node) => node.type === "BotHomeSettings");
    await act(async () => settings?.props.onDeleteBot());
    expect(conv.removeBot).toHaveBeenCalledOnce();
    expect(onDeleted).toHaveBeenCalledOnce();
    expect(field(root).value).toBe("Hello");
    await act(async () => answer.resolve(undefined));
    expect(field(root).value).toBe("");
    act(() => root.unmount());
  });
});
it("opens the matching Routine report from a push even when Main is empty", async () => {
  const { createFakeRpcClient } = await import("@sigo/daemon-protocol/testing");
  const { outsideTarget } = await import("../test/bot-outside.ts");
  const call = vi.fn(() => ({ items: [] }));
  const target = { ...outsideTarget(sampleBot()), rpc: createFakeRpcClient(call) };
  const hit = {
    id: "hit",
    botId: "iris",
    routineId: "daily",
    conversationId: "thread",
    turnId: "turn",
    triggerKind: "schedule",
    triggerSummary: "Every morning",
    createdAt: 90000,
    scheduledFor: 90000,
    manual: false,
    tainted: false,
    pushSuppressedReason: null,
    finishedAt: 92000,
    state: { kind: "reported", report: "Hello" },
  } as const;
  conversation.current = botConversation({
    target,
    routineReports: [
      { name: "Wrong", hit: { ...hit, botId: "other", conversationId: "wrong" } },
      { name: "Daily", hit },
    ],
  });
  const cache = createTestQueryClient();
  const root = render(
    <QueryClientProvider client={cache}>
      {chat({ decision: "routine:daily:turn" })}
    </QueryClientProvider>,
  );
  await vi.waitFor(() =>
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GetBotConversation",
        input: expect.objectContaining({ botId: "iris", conversationId: "thread" }),
      }),
    ),
  );
  expect(textOf(root.container)).toContain("Daily");
  expect(textOf(root.container)).not.toContain("Wrong");
});
