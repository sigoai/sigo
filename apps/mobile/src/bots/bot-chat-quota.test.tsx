import { createBotConversationStore } from "@sigo/bots/client";
import { createOutgoingMessages } from "@sigo/bots/client";
import type { BotConversationItem, BotModelReadiness, NewBotCard } from "@sigo/bots/contract";
import { newBotCard } from "@sigo/bots/testing";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import type { CodingPlanReadiness } from "@sigo/model-access/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { botDrafts } from "../terminal-drafts.ts";
import {
  approvalCard,
  botConversation,
  questionCard,
  sampleBot,
  type FakeConversation,
  botRoutes,
} from "../test/bot-chat.tsx";
import { byTestID, drawText, press, render, shows, textOf } from "../test/chat-harness.ts";
import { NEW_CARD_MS } from "../ui/patterns/request-card/useChatAnswer.ts";
import { DECISION_NOT_SENT, REPLY_NOT_SENT } from "./bot-delivery-copy.ts";

vi.mock("../ui/patterns/action-menu/ActionMenu.tsx", () => ({ ActionMenu: "ActionMenu" }));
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
  // Its sheet stays closed here.
  Sheet: () => null,
}));
const computer = vi.hoisted(() => ({ plans: [] as CodingPlanReadiness[] }));
const messages = createOutgoingMessages();
const target = {
  outgoing: () => messages,
  snapshots: { readPresence: vi.fn(), readConversation: vi.fn(), readArchivePage: vi.fn() },
  environmentKey: "env-key",
  environmentId: "env-mac",
  rpc: createFakeRpcClient(() => ({
    environmentId: "env-mac",
    credentials: [],
    detectedClis: [],
    codingPlans: computer.plans,
    quotaWindows: [],
  })),
};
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
const { buildLivePreviewRedeemUrl } = await import("./live-preview-sheet.tsx");

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  computer.plans = [];
  vi.useRealTimers();
  botDrafts.clearAll();
  live.reset();
});

/** The chat, whose card is there long enough to take a tap. */
async function open(
  first: Parameters<typeof botConversation>[0],
  props: Partial<Parameters<typeof BotChatScreen>[0]> = {},
) {
  conversation.current = botConversation({ target, ...first });
  const client = createTestQueryClient();
  const chat = (more: typeof props = {}) => (
    <QueryClientProvider client={client}>
      <BotChatScreen
        service={new URL("https://relay.example")}
        environmentId="env-mac"
        environmentName="MacBook Pro"
        online
        botId="iris"
        active
        now={2_000}
        routes={botRoutes()}
        onOpenTerminal={vi.fn()}
        {...props}
        {...more}
      />
    </QueryClientProvider>
  );
  const root = render(chat());
  await act(async () => void (await vi.advanceTimersByTimeAsync(NEW_CARD_MS + 20)));
  return { root, show: (more: typeof props) => act(() => root.render(chat(more))) };
}

const reply: Extract<BotConversationItem, { kind: "assistant_message" }> = {
  id: "m1",
  botId: "iris",
  conversationId: "iris",
  turnId: "turn-1",
  seq: 1,
  kind: "assistant_message",
  parts: [{ id: "reply", kind: "text", text: "Historical reply remains viewable." }],
  createdAt: 1_000,
};
const cardItem = (cardId: string): BotConversationItem => ({
  kind: "decision_card",
  id: `item-${cardId}`,
  botId: "iris",
  conversationId: "iris",
  seq: 2,
  cardId,
  createdAt: 1_000,
});
const offline = async () => {
  throw new Error("This Bot conversation is offline.");
};
const type = (root: ReturnType<typeof render>, text: string) =>
  act(() => void byTestID(root, "chat-field-input").props.onChangeText(text));
const canSend = (root: ReturnType<typeof render>) =>
  byTestID(root, "chat-field-send").props.disabled !== true;

const noModel: BotModelReadiness = {
  state: "no_model",
  fix: { kind: "open_model_settings" },
  checkedAt: 1,
};

/** What can stand above the message field. */
const TOPS = [
  "bot-decision-card-card-a",
  "bot-chat-quota",
  "bot-chat-ahead",
  "bot-chat-paused",
  "bot-chat-model-fix",
];

describe("BotChatScreen (IOSBotChat), when the Bot cannot work", () => {
  it("builds authenticated in-app Live Preview redeem URLs preserving single-use grant tokens", () => {
    const grant = {
      ok: true as const,
      attemptId: "attempt-41",
      title: "Live preview \u00b7 pay page",
      state: "ready" as const,
      grantToken: "tok_secret_once",
      redeemPath: "/preview/redeem?grant=tok_secret_once",
      expiresAt: 999999,
    };
    const service = new URL("https://relay.example");
    expect(buildLivePreviewRedeemUrl(service, grant)).toBe(
      "https://relay.example/preview/redeem?grant=tok_secret_once",
    );
    expect(buildLivePreviewRedeemUrl(service, grant, "11111111-1111-4111-8111-111111111111")).toBe(
      "https://relay.example/v1/environments/11111111-1111-4111-8111-111111111111/preview/redeem?grant=tok_secret_once",
    );
  });

  it("shows one thing at a time above the message field, the most urgent first", async () => {
    const paused = sampleBot({ status: "paused" });
    const everything = {
      bot: paused,
      items: [reply],
      decisionCards: [approvalCard("card-a")],
      modelReadiness: noModel,
    };
    const tops = async (...args: Parameters<typeof open>) => {
      const { root } = await open(...args);
      const shown = TOPS.filter((id) => shows(root, id));
      act(() => root.unmount());
      return shown;
    };
    const noAsk = { ...everything, decisionCards: [] };
    expect(await tops({ state: everything }, { quotaExhausted: true })).toEqual(["bot-chat-quota"]);
    expect(await tops({ state: everything })).toEqual(["bot-decision-card-card-a"]);
    expect(await tops({ state: noAsk }, { online: false })).toEqual(["bot-chat-ahead"]);
    expect(await tops({ state: noAsk })).toEqual(["bot-chat-paused"]);
    expect(await tops({ state: { ...noAsk, bot: sampleBot() } })).toEqual(["bot-chat-model-fix"]);
    expect(await tops({ state: { items: [reply] } })).toEqual([]);
  });

  it("says when the Cloud computer's time is used up, wakes nothing and keeps the history", async () => {
    const loadEarlierMessages = vi.fn(async () => undefined);
    const onViewPlans = vi.fn();
    const onMoveBackToLocal = vi.fn();
    const { root, show } = await open(
      {
        state: {
          bot: sampleBot({ runtime: "cloud", status: "quota_exhausted" }),
          items: [reply],
        },
        readOnlySource: "snapshot",
        quotaExhausted: true,
        hasEarlierMessages: true,
        loadingEarlier: false,
        loadEarlierMessages,
      },
      {
        online: false,
        quotaExhausted: true,
        environmentName: "cloud-1",
        resetTimeLabel: "8:00",
        onViewPlans,
        onMoveBackToLocal,
      },
    );
    expect(shows(root, "bot-msg-assistant-1")).toBe(true);
    expect(textOf(byTestID(root, "bot-chat-quota"))).toContain(
      "Iris goes on at 8:00 by itself, or right now on your own computer.",
    );
    // What is written waits on the phone.
    type(root, "Later");
    expect(canSend(root)).toBe(true);
    expect(shows(root, "bot-chat-ahead")).toBe(false);

    await press(root, "Load earlier messages");
    expect(loadEarlierMessages).toHaveBeenCalledOnce();
    await press(root, "See plans");
    await press(root, "Move to your computer\u2026");
    expect(onViewPlans).toHaveBeenCalledOnce();
    expect(onMoveBackToLocal).toHaveBeenCalledOnce();

    // The app shell wires neither action today, so the card keeps only its explanation.
    show({ onViewPlans: undefined, onMoveBackToLocal: undefined, resetTimeLabel: undefined });
    expect(textOf(byTestID(root, "bot-chat-quota"))).toContain("Iris goes on tomorrow by itself.");
    expect(shows(root, "bot-chat-view-plans")).toBe(false);
    expect(shows(root, "bot-chat-move-local")).toBe(false);
    act(() => root.unmount());
  });

  it("takes words while the computer is offline, and says where they wait", async () => {
    const { root } = await open({ state: { items: [reply] } }, { online: false });
    expect(textOf(byTestID(root, "bot-chat-ahead"))).toBe(
      "MacBook Pro is offline. What you send waits on this iPhone.",
    );
    type(root, "Hello");
    expect(canSend(root)).toBe(true);
    act(() => root.unmount());
  });

  it("resumes a paused Bot, which keeps a message until then and still takes an answer", async () => {
    const paused = { bot: sampleBot({ status: "paused" }), items: [reply] };
    const { root } = await open({ state: paused });
    await press(root, "Resume");
    expect(conversation.current.updateBotAction).toHaveBeenCalledExactlyOnceWith("resume");
    type(root, "Go on");
    expect(canSend(root)).toBe(true);
    act(() => root.unmount());

    const asks = await open({ state: { ...paused, decisionCards: [approvalCard("card-a")] } });
    drawText(asks.root);
    await press(asks.root, "Approve");
    expect(conversation.current.answerCard).toHaveBeenCalledExactlyOnceWith("card-a", 1, {
      decision: "approve",
      fullTextOpened: true,
    });
    act(() => asks.root.unmount());
  });

  it("takes a message for a Bot without a model, which waits, and an answer in words", async () => {
    const state = { items: [reply], modelReadiness: noModel };
    const { root } = await open({ state });
    type(root, "Hello");
    expect(canSend(root)).toBe(true);
    act(() => root.unmount());

    const asks = await open({ state: { ...state, decisionCards: [approvalCard("card-a")] } });
    type(asks.root, "Not today");
    expect(canSend(asks.root)).toBe(true);
    act(() => asks.root.unmount());
  });
});

describe("BotChatScreen (IOSBotChat), at a limit that ends by itself", () => {
  it("says it in one line with the way around it, and has no card", async () => {
    const limited = {
      state: "limit_reached",
      codingPlan: "codex",
      fix: { kind: "wait_for_reset", resetsAt: null },
      checkedAt: null,
    } as const;
    const { root } = await open({ state: { items: [reply], modelReadiness: limited } });
    expect(textOf(byTestID(root, "bot-chat-limit"))).toBe(
      "Your Codex plan is used up. What you send waits.",
    );
    expect(shows(root, "bot-chat-other-model")).toBe(true);
    expect(shows(root, "bot-chat-model-fix")).toBe(false);
    type(root, "Hello");
    expect(canSend(root)).toBe(true);
    act(() => root.unmount());
  });
});

describe("BotChatScreen (IOSBotChat), what the Bot asks", () => {
  it("stands in the card at the bottom and not in the text, where a settled one is a line", async () => {
    const { root } = await open({
      state: {
        items: [reply, cardItem("open"), cardItem("done")],
        decisionCards: [
          approvalCard("open"),
          approvalCard("done", {
            status: "answered",
            answer: { decision: "approve" },
            answeredBy: "MacBook Pro",
          }),
        ],
      },
    });
    // Once: in the text it only leaves its line.
    byTestID(root, "bot-decision-card-open");
    expect(textOf(byTestID(root, "bot-decision-card-done"))).toContain("Answered on MacBook Pro");
    // Speech stays hidden: this build has no SigoVoiceDictation module.
    expect(shows(root, "bot-chat-mic")).toBe(false);
    act(() => root.unmount());
  });

  it("takes no answer while its computer is offline", async () => {
    const { root } = await open(
      { state: { items: [reply], decisionCards: [approvalCard("card-a")] } },
      { online: false },
    );
    expect(textOf(byTestID(root, "bot-decision-card-card-a"))).toContain("MacBook Pro is offline");
    expect(byTestID(root, "bot-decision-card-card-a-approve").props.disabled).toBe(true);
    type(root, "Not today");
    expect(canSend(root)).toBe(false);
    act(() => root.unmount());
  });

  it("has the light over the card while it asks, and leads on once it is answered here", async () => {
    const asked = { items: [reply], decisionCards: [approvalCard("card-a")] };
    const settled = { items: [reply], decisionCards: [] };
    const next = { name: "Android wrap-up", question: "Move on?", left: 2, onOpen: vi.fn() };
    const { root, show } = await open({ state: asked }, { next, onHome: vi.fn() });
    const over = () => [shows(root, "tab-light"), shows(root, "chat-next")];
    expect(over()).toEqual([true, false]);

    // Answered on another device: nothing here led to it.
    conversation.current = botConversation({ state: settled });
    show({});
    expect(over()).toEqual([false, false]);

    conversation.current = botConversation({ state: asked });
    show({});
    await act(async () => void (await vi.advanceTimersByTimeAsync(NEW_CARD_MS + 20)));
    drawText(root);
    await press(root, "Approve");
    conversation.current = botConversation({ state: settled });
    show({});
    expect(over()).toEqual([false, true]);

    type(root, "One more thing");
    await press(root, "Send");
    expect(over()).toEqual([false, false]);
    act(() => root.unmount());
  });

  it("says when an answer was not delivered, and gives its words back", async () => {
    const answerCard = vi.fn(offline);
    const { root } = await open({
      state: { items: [reply], decisionCards: [approvalCard("card-a")] },
      answerCard,
    });
    const card = () => textOf(byTestID(root, "bot-decision-card-card-a"));
    drawText(root);
    await press(root, "Approve");
    expect(card()).toContain(DECISION_NOT_SENT);
    expect(shows(root, "chat-problem")).toBe(false);
    type(root, " Wait for the release ");
    await press(root, "Send");
    expect(answerCard).toHaveBeenLastCalledWith("card-a", 1, {
      decision: "reject",
      note: "Wait for the release",
    });
    expect(card()).toContain(DECISION_NOT_SENT);
    expect(byTestID(root, "chat-field-input").props.value).toBe("Wait for the release");
    act(() => root.unmount());
  });

  it("answers a question by an option or in words, and says when the words may not have arrived", async () => {
    const replyCard = vi.fn(offline);
    const { root } = await open({
      state: { items: [reply], decisionCards: [questionCard("card-q")] },
      replyCard,
    });
    await press(root, "Fix together");
    expect(conversation.current.answerCard).toHaveBeenCalledExactlyOnceWith("card-q", 1, {
      kind: "option",
      optionKey: "1",
      label: "Fix together",
    });
    type(root, "Only on the Mac");
    await press(root, "Send");
    expect(replyCard).toHaveBeenCalledExactlyOnceWith(
      "card-q",
      "Only on the Mac",
      expect.any(String),
    );
    expect(textOf(byTestID(root, "bot-decision-card-card-q"))).toContain(REPLY_NOT_SENT);
    expect(byTestID(root, "chat-field-input").props.value).toBe("Only on the Mac");
    act(() => root.unmount());
  });

  it("keeps the failed answer ahead of the text typed while it was on its way", async () => {
    let fail: (error: Error) => void = () => undefined;
    const { root } = await open({
      state: { items: [reply], decisionCards: [approvalCard("card-a")] },
      answerCard: vi.fn(() => new Promise<never>((_, reject) => void (fail = reject))),
    });
    type(root, "Not today");
    await press(root, "Send");
    type(root, "Something newer");
    await act(async () => fail(new Error("Offline")));
    expect(byTestID(root, "chat-field-input").props.value).toBe("Not today\nSomething newer");
    act(() => root.unmount());
  });

  it.each([
    [{ reason: "already_settled" }, "Already handled on another device."],
    [{ reason: "expired" }, "This request has expired."],
    [{ reason: "invalid_answer", detail: "Pick one." }, "Not sent. Pick one."],
  ])("says why an answer was not taken: %o", async (refusal, text) => {
    const { root } = await open({
      state: { items: [reply], decisionCards: [approvalCard("card-a")] },
      answerCard: vi.fn(async () => ({ ok: false, ...refusal }) as never),
    });
    drawText(root);
    await press(root, "Approve");
    expect(textOf(root.container)).toContain(text);
    act(() => root.unmount());
  });
});

describe("BotChatScreen (IOSBotChat), a Bot proposal", () => {
  it("requires the whole job before Create and sends the owner's changes as a message", async () => {
    const responsibility = "Read the pull requests. ".repeat(30) + "Never merge.";
    const card = { ...newBotCard, payload: { ...newBotCard.payload, responsibility } };
    const { root } = await open({
      state: { items: [reply, cardItem(card.id)], decisionCards: [card] },
    });
    expect(textOf(byTestID(root, "chat-card"))).toContain("Cut here.");
    expect(textOf(root.container)).not.toContain("Never merge.");
    expect(byTestID(root, "bot-proposal-create").props.disabled).toBe(true);
    expect(byTestID(root, "chat-field-input").props.placeholder).toBe("Or say what to change");
    type(root, "Only on Mondays");
    await press(root, "Send");
    expect(conversation.current.outgoing.say).toHaveBeenCalledWith(
      { text: "Only on Mondays" },
      expect.any(String),
    );
    expect(conversation.current.answerCard).not.toHaveBeenCalled();
    await press(root, "Show full text");
    expect(textOf(root.container)).toContain(responsibility);
    await press(root, "Create");
    expect(conversation.current.answerCard).toHaveBeenCalledWith(card.id, 1, {
      decision: "create",
      fullTextOpened: true,
    });
    act(() => root.unmount());
  });
});

describe("BotChatScreen (IOSBotChat), a Bot proposal in the conversation", () => {
  beforeEach(() => {
    const clock = vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(-480);
    return () => clock.mockRestore();
  });

  it.each([
    ["iPhone", undefined, "Starts Weekdays at 17:00"],
    ["MacBook Pro", undefined, "on MacBook Pro"],
    ["iPhone", "GitHub", "Needs you to sign in to GitHub"],
  ] as const)(
    "opens the created Bot from its line on %s",
    async (answeredBy, needsSignIn, note) => {
      const onOpenBot = vi.fn();
      const card: NewBotCard = {
        ...newBotCard,
        status: "answered",
        answeredBy,
        answer: {
          decision: "created",
          botId: "bot_2",
          modelId: null,
          ...(needsSignIn && { needsSignIn }),
        },
      };
      const { root } = await open(
        {
          state: { items: [reply, cardItem(card.id)], decisionCards: [card] },
        },
        { onOpenBot },
      );
      expect(textOf(byTestID(root, "bot-chat-timeline"))).toContain("Created Nova");
      expect(shows(root, "bot-proposal-card")).toBe(false);
      await press(root, `Created Nova, ${note}`);
      expect(onOpenBot).toHaveBeenCalledWith("bot_2");
      act(() => root.unmount());
    },
  );
});

describe("BotChatScreen (IOSBotChat), choices on a Bot proposal", () => {
  beforeEach(() => {
    const clock = vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(-480);
    return () => clock.mockRestore();
  });

  it("keeps the named plan on Create when that plan is no longer ready", async () => {
    computer.plans = [
      {
        codingPlan: "claude-code",
        displayName: "Claude Code",
        readiness: { state: "ready", codingPlan: "claude-code", fix: null, checkedAt: 1 },
      },
    ];
    const card = { ...newBotCard, payload: { ...newBotCard.payload, modelId: "codex" } };
    const { root } = await open({
      state: { items: [reply, cardItem(card.id)], decisionCards: [card] },
    });
    expect(byTestID(root, "bot-proposal-model").props.options).toEqual([
      { label: "Claude Code", value: "claude-code" },
    ]);
    await press(root, "Create");
    expect(conversation.current.answerCard).toHaveBeenCalledWith(card.id, 1, {
      decision: "create",
      modelId: "codex",
    });
    act(() => root.unmount());
  });

  it("shows the complete grants and uses the model picked from the ready plans", async () => {
    computer.plans = [
      {
        codingPlan: "claude-code",
        displayName: "Claude Code",
        readiness: { state: "ready", codingPlan: "claude-code", fix: null, checkedAt: 1 },
      },
      {
        codingPlan: "codex",
        displayName: "Codex",
        readiness: { state: "ready", codingPlan: "codex", fix: null, checkedAt: 1 },
      },
    ];
    const card: NewBotCard = {
      ...newBotCard,
      payload: {
        ...newBotCard.payload,
        outsideText: true,
        uses: [
          ...newBotCard.payload.uses,
          {
            connectorId: "linear",
            service: "Linear",
            account: "Payments",
            level: "write",
            signIn: true,
          },
        ],
      },
    };
    const { root } = await open({
      state: { items: [reply, cardItem(card.id)], decisionCards: [card] },
    });
    const proposal = byTestID(root, "bot-proposal-card");
    expect(textOf(proposal)).toContain("had read text from outside Sigo");
    expect(
      proposal.queryAll((node) => node.props.accessibilityRole === "header")[0]?.children,
    ).toEqual(["Create Nova?"]);
    expect(
      proposal
        .queryAll((node) => node.props.accessible === true)
        .map((node) => node.props.accessibilityLabel),
    ).toEqual([
      "Starts: Weekdays at 17:00",
      "Uses: GitHub Read only",
      "Uses: Linear Payments Read and write · Sign in after creating",
      "Skills: PR acceptance",
      "Computer: MacBook Pro",
    ]);
    const picker = byTestID(root, "bot-proposal-model");
    expect(picker.props.accessibilityLabel).toBe("Model: Claude Code");
    act(() => picker.props.onSelect("codex"));
    expect(byTestID(root, "bot-proposal-model").props.accessibilityLabel).toBe("Model: Codex");
    await press(root, "Create");
    expect(conversation.current.answerCard).toHaveBeenCalledWith(card.id, 1, {
      decision: "create",
      modelId: "codex",
    });
    act(() => root.unmount());
  });
});

describe("BotChatScreen (IOSBotChat), proposal outcomes", () => {
  const state = { items: [reply, cardItem(newBotCard.id)], decisionCards: [newBotCard] };
  it("keeps the proposal after a failed Create, and lets the owner decline it", async () => {
    const { root } = await open({
      state,
      answerCard: vi.fn(
        async () => ({ ok: false, reason: "invalid_answer", detail: "The disk is full." }) as const,
      ),
    });
    expect(textOf(root.container)).toContain("None is ready");
    await press(root, "Create");
    expect(textOf(root.container)).toContain("The disk is full.");
    await press(root, "Try again");
    await press(root, "Not now");
    expect(conversation.current.answerCard).toHaveBeenLastCalledWith(newBotCard.id, 1, {
      decision: "not_now",
    });
    act(() => root.unmount());
  });

  it("holds both answers during creation and when the computer is offline", async () => {
    const { root, show } = await open({ state, answeringCardId: newBotCard.id });
    expect(textOf(root.container)).toContain("Creating");
    expect(byTestID(root, "bot-proposal-create").props.disabled).toBe(true);
    show({ online: false });
    expect(textOf(root.container)).toContain("Computer offline");
    expect(byTestID(root, "bot-proposal-create").props.disabled).toBe(true);
    expect(
      root.container.queryAll((node) => node.props.disabled === true && textOf(node) === "Not now"),
    ).toHaveLength(1);
    act(() => root.unmount());
  });

  it.each([
    ["superseded", "Changed the proposal of Nova"],
    ["answered", "Did not create Nova"],
  ] as const)("shows a %s proposal as text without another action", async (status, words) => {
    const card: NewBotCard = {
      ...newBotCard,
      status,
      ...(status === "answered" && { answer: { decision: "not_now" } as const }),
    };
    const { root } = await open({ state: { ...state, decisionCards: [card] } });
    expect(textOf(byTestID(root, "bot-chat-timeline"))).toContain(words);
    expect(shows(root, "bot-proposal-card")).toBe(false);
    act(() => root.unmount());
  });

  it("shows the new Bot's first message when the job is already known", async () => {
    const { root } = await open({
      state: {
        bot: sampleBot({ name: "Nova", responsibility: newBotCard.payload.responsibility }),
        items: [
          {
            ...reply,
            kind: "assistant_message",
            parts: [
              { id: "intro", kind: "text", text: "I tell you which pull requests wait for you." },
            ],
          },
        ],
      },
    });
    expect(textOf(root.container)).toContain("I tell you which pull requests wait for you.");
    expect(textOf(root.container)).not.toContain("What should Nova do?");
    act(() => root.unmount());
  });
});
