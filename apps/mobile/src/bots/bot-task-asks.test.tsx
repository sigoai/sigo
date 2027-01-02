import { createBotConversationStore } from "@sigo/bots/client";
import type { BotConversationItem, LocalTask } from "@sigo/bots/contract";
import { botQueryKeys, useLocalTaskCards } from "@sigo/bots/headless";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import type { TerminalReference } from "@sigo/terminals/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { KeyboardController, useKeyboardState } from "react-native-keyboard-controller";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { botDrafts } from "../terminal-drafts.ts";
import { botConversation, botRoutes, localTask, native } from "../test/bot-chat.tsx";
import { byTestID, drawText, press, render, shows, textOf } from "../test/chat-harness.ts";
import { noLocalTasks } from "../test/no-local-tasks.ts";
import { SheetPresenceProvider } from "../ui/infra/sheet-presence/SheetPresenceProvider.tsx";
import { NEW_CARD_MS } from "../ui/patterns/request-card/useChatAnswer.ts";
import type { BotChatScreenProps } from "./bot-chat-props.ts";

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

/** The computer of the Bot: what it was told, and whether it answers. */
const computer = vi.hoisted(() => ({
  sent: [] as { readonly method: string; readonly [field: string]: unknown }[],
  away: false,
}));
const target = {
  ...noLocalTasks().target,
  rpc: createFakeRpcClient(({ method, input }) => {
    computer.sent.push({ method, ...input });
    return computer.away ? Promise.reject(new Error("Offline")) : new Promise(() => undefined);
  }),
};
const said: BotConversationItem = {
  id: "m1",
  botId: "iris",
  conversationId: "iris",
  turnId: "turn-1",
  seq: 1,
  kind: "assistant_message",
  parts: [{ id: "reply", kind: "text", text: "Codex works on it." }],
  createdAt: 1_000,
};
const conversation = botConversation({ state: { items: [said] } });
const live = createBotConversationStore("iris");
vi.mock("./use-bot-conversation.ts", () => ({
  useBotConversation: () => ({
    ...conversation,
    liveConversation: live,
    localTasks: {
      ...useLocalTaskCards(
        target,
        "iris",
        { live: false, offline: false, computer: { kind: "own", name: "Studio" }, now: 62_000 },
        () => "click",
      ),
      target,
      hasTerminal: ({ terminalId }: { readonly terminalId: string }) => terminalId === "term",
    },
  }),
}));

const { BotChatScreen } = await import("./bot-chat-screen.tsx");

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  botDrafts.clearAll();
  computer.sent.length = 0;
  computer.away = false;
  vi.clearAllMocks();
});

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/** The chat of a Bot with these Tasks, whose card is there long enough to take a tap. */
async function open(tasks: readonly LocalTask[], page: Partial<BotChatScreenProps> = {}) {
  const queries = createTestQueryClient();
  queries.setQueryData(botQueryKeys.localTasks("env", "iris"), { tasks, proposals: [] });
  const onOpenTerminal = vi.fn<(terminal: TerminalReference, title?: string) => void>();
  const screen = (over: Partial<BotChatScreenProps>) => (
    <QueryClientProvider client={queries}>
      <SheetPresenceProvider>
        <BotChatScreen
          service={new URL("https://relay.example")}
          environmentId="env-mac"
          environmentName="Studio"
          online
          botId="iris"
          active
          now={62_000}
          routes={botRoutes()}
          onOpenTerminal={onOpenTerminal}
          {...over}
        />
      </SheetPresenceProvider>
    </QueryClientProvider>
  );
  const root = render(screen(page));
  await wait(NEW_CARD_MS + 20);
  const field = () => byTestID(root, "chat-field-input").props;
  return {
    root,
    become: (over: Partial<BotChatScreenProps>) => act(() => root.render(screen(over))),
    onOpenTerminal,
    field,
    text: () => textOf(root.container),
    async press(name: string) {
      await press(root, name);
      await wait(NEW_CARD_MS + 20);
    },
    write: (text: string) => void act(() => field().onChangeText(text)),
  };
}

const request: LocalTask["agentRequests"][number] = {
  id: "q1",
  attemptId: "asks-a1",
  kind: "question",
  state: "waits_for_owner",
  about: "",
  command: "",
  files: [],
  questions: [
    {
      text: "Which color?",
      several: false,
      options: [
        { label: "Red", description: "" },
        { label: "Blue", description: "" },
      ],
      ownWords: true,
    },
    {
      text: "Which sizes?",
      several: true,
      options: [
        { label: "S", description: "" },
        { label: "M", description: "" },
      ],
      ownWords: false,
    },
  ],
  canApprove: false,
  answeredByBot: false,
  answer: "",
  correction: "",
  correctionWaiting: false,
  askedAt: 2000,
  cut: false,
};
const asks = (overrides: Partial<LocalTask> = {}) =>
  localTask("asks", {
    state: "needs_you",
    openDecisions: [{ kind: "question", requestId: "q1" }],
    agentRequests: [request],
    ...overrides,
  });
const guardrail = asks({
  openDecisions: [{ kind: "guardrail", requestId: "q1" }],
  agentRequests: [
    {
      ...request,
      kind: "permission",
      questions: [{ text: "Run this command?", several: false, options: [], ownWords: false }],
      command: "git push origin main",
      guardrail: "Merge to main",
      canApprove: true,
    },
  ],
});
const failed = localTask("fails", {
  state: "needs_you",
  attempts: [
    {
      id: "a1",
      state: "lost",
      failure: "not_started",
      endingNote: "Could not start codex",
      origin: "dispatched",
      requirementsVersion: 1,
      createdAt: 1000,
    },
  ],
  openDecisions: [{ kind: "failure", attemptId: "a1" }],
});
const delivered = localTask("login", {
  state: "needs_you",
  attempts: [
    {
      id: "a1",
      state: "delivered",
      origin: "dispatched",
      requirementsVersion: 1,
      createdAt: 1000,
    },
  ],
  revisions: [
    { number: 1, attemptId: "a1", review: "open", summary: "Fixed it", presentedAt: 2000 },
  ],
  openDecisions: [{ kind: "review", revision: 1 }],
});

it.each([
  ["the message field, which takes words too", true, "Send 1 answer"],
  ["the card, for a question that takes no words", false, "Send 1"],
])(
  "asks the questions of an agent one by one and sends all answers from %s",
  async (_, ownWords, send) => {
    const [color, sizes] = request.questions;
    if (!color || !sizes) throw new Error("The fixture has two questions");
    const questions = [color, { ...sizes, ownWords }];
    const chat = await open([asks({ agentRequests: [{ ...request, questions }] })]);
    expect(chat.text()).toContain("Question 1 of 2");
    await chat.press("Red");
    expect(chat.text()).toContain("Question 2 of 2");
    await chat.press("M");
    expect(computer.sent).toEqual([]);
    await chat.press(send);
    expect(computer.sent).toMatchObject([
      {
        method: "AnswerAgentRequest",
        requestId: "q1",
        answers: [{ options: [0] }, { options: [1] }],
      },
    ]);
  },
);

it("takes the words of the field as the answer to the question that is shown, not as a message", async () => {
  const [color] = request.questions;
  if (!color) throw new Error("The fixture has a question");
  const chat = await open([asks({ agentRequests: [{ ...request, questions: [color] }] })]);
  chat.write("Green");
  await chat.press("Send");
  expect(computer.sent).toMatchObject([
    { method: "AnswerAgentRequest", answers: [{ options: [], text: "Green" }] },
  ]);
  expect(conversation.outgoing.say).not.toHaveBeenCalled();
});

it("shows what a Guardrail stopped and approves it for this one time", async () => {
  const chat = await open([guardrail]);
  expect(chat.text()).toContain("git push origin main");
  drawText(chat.root);
  await chat.press("Approve");
  expect(computer.sent).toMatchObject([
    { method: "DecideAgentGuardrail", requestId: "q1", approve: true },
  ]);
});

it("starts failed work again, or takes what to try next in words", async () => {
  const again = await open([failed]);
  await again.press("Try again");
  expect(computer.sent).toMatchObject([
    { method: "AnswerTaskFailure", taskId: "fails", attemptId: "a1", restart: true },
  ]);

  computer.sent.length = 0;
  const words = await open([failed]);
  words.write("Use the other branch");
  await words.press("Send");
  expect(computer.sent).toMatchObject([
    { method: "AnswerTaskFailure", attemptId: "a1", text: "Use the other branch" },
  ]);
});

it("takes the words of the field as what should change while a result waits", async () => {
  const chat = await open([delivered]);
  expect(shows(chat.root, "review-card")).toBe(true);
  expect(chat.field().placeholder).toBe("Or say what to change");
  await chat.press("Request changes\u2026");
  expect(native.focus).toHaveBeenCalledOnce();

  vi.mocked(useKeyboardState).mockReturnValue(true);
  chat.write(" Add a test. ");
  expect(textOf(byTestID(chat.root, "bot-chat-changes-to"))).toBe("Changes to Task login");
  await chat.press("Do not request changes");
  expect(vi.mocked(KeyboardController.dismiss)).toHaveBeenCalledOnce();
  vi.mocked(useKeyboardState).mockReturnValue(false);

  await chat.press("Send");
  expect(computer.sent).toMatchObject([
    { method: "RequestDeliveryChanges", feedback: "Add a test." },
  ]);
  expect(conversation.outgoing.say).not.toHaveBeenCalled();
});

it("takes words as a message while the computer is away, which needs no computer", async () => {
  const chat = await open([delivered], { online: false });
  expect(shows(chat.root, "review-card")).toBe(true);
  expect(chat.field().placeholder).toBe("Message Iris");
  chat.write("Add a test.");
  await chat.press("Send");
  expect(computer.sent).toEqual([]);
  expect(conversation.outgoing.say).toHaveBeenCalledExactlyOnceWith(
    { text: "Add a test." },
    expect.any(String),
  );
});

it("gives words back that did not arrive, for the same result", async () => {
  computer.away = true;
  const chat = await open([delivered]);
  chat.write("Add a test.");
  await chat.press("Send");
  await wait(60_000);
  expect(chat.field().value).toBe("Add a test.");
  expect(shows(chat.root, "review-card")).toBe(true);
  // Only the person sends it again.
  expect(computer.sent).toHaveLength(1);
});

it("shows a question before a result, unless the person went to the result", async () => {
  const chat = await open([delivered, failed]);
  expect(shows(chat.root, "failed-question-card")).toBe(true);
  expect(shows(chat.root, "review-card")).toBe(false);

  const gone = await open([delivered, failed], { task: { id: "login" } });
  expect(shows(gone.root, "failed-question-card")).toBe(false);
  await gone.press("Accept");
  expect(computer.sent).toMatchObject([{ method: "AcceptDelivery", taskId: "login" }]);
});

it("shows the ask of the Task that the person comes from first", async () => {
  const chat = await open([asks(), failed]);
  expect(shows(chat.root, "failed-question-card")).toBe(true);
  await chat.press("Task asks. Needs your answer");
  await chat.press("Show in chat");
  expect(shows(chat.root, "failed-question-card")).toBe(false);
  expect(chat.text()).toContain("Which color?");
});

it("leads from a Side conversation to Main, which shows what the Task asks first", async () => {
  const routes = botRoutes();
  const side = await open([asks(), failed]);
  await side.press("Task asks. Needs your answer");
  side.become({ conversation: "side_a", routes });
  await side.press("Show in chat");
  expect(routes.showTask).toHaveBeenCalledExactlyOnceWith("asks");

  const main = await open([asks(), failed], { task: { id: "asks" } });
  expect(shows(main.root, "failed-question-card")).toBe(false);
  expect(main.text()).toContain("Which color?");
});

it("offers the terminal of an agent that can only be answered there, when this phone knows it", async () => {
  const waits = (terminalId: string) =>
    asks({
      attempts: [
        {
          id: "asks-a1",
          state: "running",
          origin: "dispatched",
          requirementsVersion: 1,
          createdAt: 1000,
          botTerminal: { coreId: "core", terminalId, inUse: true },
        },
      ],
      agentRequests: [{ ...request, kind: "screen", questions: [] }],
    });
  const known = await open([waits("term")]);
  await known.press("Open terminal");
  expect(known.onOpenTerminal).toHaveBeenCalledOnce();
  act(() => known.root.unmount());

  const unknown = await open([waits("gone")]);
  expect(unknown.text()).toContain("Answer the agent in its terminal");
  expect(unknown.text()).not.toContain("Open terminal");
});
