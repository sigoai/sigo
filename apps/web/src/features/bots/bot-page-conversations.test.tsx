// Which conversation of a Bot stands on its page (SIGO-1474), from address to address: the real routes, the real page and
// the real client, against a computer that keeps the conversations.
import type { AccountSession } from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import type {
  BotConversationItem,
  BotConversationSummary,
  BotDecisionCardView,
} from "@sigo/bots/contract";
import { createBotComputer, sideConversation, type TestBotComputer } from "@sigo/bots/testing";
import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createTestQueryClient } from "@sigo/state/testing";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createAppRouter } from "../../router.tsx";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
import { forgetBotOutgoing } from "./bot-outgoing-storage.ts";
import { iris } from "./testing/iris.ts";

vi.mock("../environment/device-key.ts", async (original) => ({
  ...(await original<typeof import("../environment/device-key.ts")>()),
  deviceKeyEnvironments: vi.fn(async () => []),
}));

const SERVICE = "https://relay.example.com";
const MAC = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const ADA: AccountSession = {
  user: { id: "u1", name: "Ada", email: "ada@example.com" },
  session: { expiresAt: new Date("2030-01-01T00:00:00Z") },
};
const bot = {
  ...iris,
  id: "bot_iris00000001",
  ownerConversationId: "bot_iris00000001",
  environmentId: MAC,
  needsYouCount: 0,
  inProgressCount: 0,
};
/** Where this browser keeps what the computer has not confirmed. */
const OUTGOING = `sigo:bot-outgoing:v1:${encodeURIComponent(SERVICE)}:${MAC}:${bot.id}`;
const refunds = sideConversation("side_refunds", { title: "Refunds", lastActivityAt: 3000 });
const coupons = sideConversation("side_coupons", { title: "Coupons", lastActivityAt: 4000 });

const question = (
  id: string,
  more: { readonly conversationId: string; readonly createdAt?: number },
): BotDecisionCardView => ({
  id,
  botId: bot.id,
  kind: "question",
  status: "pending",
  version: 1,
  createdAt: 1000,
  updatedAt: 1000,
  payload: { title: id, prompt: `Is ${id} right?`, answerableOn: "trusted_device", options: [] },
  ...more,
});

const unanswered = (id: string, message: BotConversationItem): BotDecisionCardView => ({
  id,
  botId: bot.id,
  conversationId: message.conversationId,
  kind: "error",
  status: "pending",
  version: 1,
  createdAt: 1000,
  updatedAt: 1000,
  payload: {
    title: "Codex stopped before answering",
    summary: "Codex exited with code 1 before its first reply.",
    cause: "model",
    retryItemId: message.id,
  },
});

function openPage(
  search: Readonly<Record<string, string>> = {},
  {
    sides = [refunds, coupons],
    cards = [],
    of = bot,
    before,
  }: {
    readonly sides?: readonly BotConversationSummary[];
    readonly cards?: readonly BotDecisionCardView[];
    readonly of?: typeof bot;
    /** What the computer has before the page opens. */
    readonly before?: (computer: TestBotComputer) => void;
  } = {},
) {
  const computer = createBotComputer(of, sides, cards);
  before?.(computer);
  const { client } = resolveEnvironmentSession({
    service: new URL(SERVICE),
    environmentId: MAC,
  })!;
  vi.spyOn(client, "rpc", "get").mockReturnValue(computer.target.rpc);
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(accountQueryKeys.session(SERVICE), ADA);
  queryClient.setQueryData(accountQueryKeys.environments(SERVICE), {
    quota: 3,
    environments: [
      {
        id: MAC,
        name: "Studio",
        online: true,
        latencyMs: null,
        generation: 1,
        linkedAt: new Date("2026-12-01T00:00:00Z"),
        lastSeenAt: new Date("2026-12-24T00:00:00Z"),
      },
    ],
  });
  const history = createMemoryHistory({
    initialEntries: [
      `/computers/${MAC}/bots/${bot.id}?${new URLSearchParams({ service: SERVICE, ...search })}`,
    ],
  });
  const router = createAppRouter({ queryClient }, history);
  render(<RouterProvider router={router} />, { container: document });
  const param = (name: string) => new URLSearchParams(history.location.search).get(name);
  return {
    computer,
    history,
    queryClient,
    conversation: () => param("conversation"),
    decision: () => param("decision"),
  };
}

const title = () => screen.findByRole("heading", { level: 1 });
const field = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message Iris" });
const write = async (text: string) => fireEvent.change(await field(), { target: { value: text } });
async function send(text: string) {
  await write(text);
  await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}
const back = async () =>
  fireEvent.click(await screen.findByRole("button", { name: /^Back to the conversation/ }));
async function row(name: string) {
  const toggle = await screen.findByRole("button", { name: /^Iris, .*Conversations/ });
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  const tab = await screen.findByRole("tab", { name: /^Conversations/ });
  if (tab.getAttribute("aria-selected") !== "true") fireEvent.click(tab);
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      `[data-slot="bot-conversation-row"][aria-label^="${name}"]`,
    );
    expect(found).not.toBeNull();
    return found!;
  });
}
const openRow = async (name: string) => fireEvent.click(await row(name));
const newConversation = async () => {
  await row("Main conversation");
  fireEvent.click(document.querySelector('[data-slot="bot-new-conversation-button"]')!);
};

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  forgetBotOutgoing({ kind: "service", origin: SERVICE });
  localStorage.clear();
  localStorage.setItem(`sigo-account:${SERVICE}`, "token");
  vi.mocked(fetch).mockImplementation(() => new Promise<Response>(() => undefined));
});
afterEach(() => vi.unstubAllGlobals());

test("the way back from the conversation of a decision link leads to Main", async () => {
  const page = openPage(
    { decision: "card-side" },
    { cards: [question("card-side", { conversationId: refunds.id })] },
  );
  await waitFor(async () => expect(await title()).toHaveTextContent("Refunds"));
  await waitFor(() => expect(page.conversation()).toBe(refunds.id));
  await back();
  await waitFor(async () => expect(await title()).toHaveTextContent("Iris"));
  expect(page.conversation()).toBeNull();
  expect(page.decision()).toBeNull();
});

test("an address with a decision and another conversation stays at that conversation", async () => {
  const page = openPage(
    { decision: "card-side", conversation: coupons.id },
    { cards: [question("card-side", { conversationId: refunds.id })] },
  );
  await waitFor(async () => expect(await title()).toHaveTextContent("Coupons"));
  await row("Refunds");
  expect(await title()).toHaveTextContent("Coupons");
  expect(page.conversation()).toBe(coupons.id);
});

const bubbles = () => [...document.querySelectorAll('[data-slot="bot-user-message"]')];
const bubble = (words: string) => bubbles().find((each) => each.textContent === words);
const line = () => document.querySelector('[data-slot="bot-message-line"]')?.textContent;
const operations = (computer: TestBotComputer) =>
  computer.asked("SendBotMessage").map((input) => input["operationId"]);

test("an answer is read once a person looks at it, and not because its page is open", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const answered = { ...refunds, lastMessageSeq: 2, readSeq: 1, unread: true };
  const { computer } = openPage({ conversation: refunds.id }, { sides: [answered] });
  await field();
  const marks = () => computer.calls.filter(({ method }) => method === "MarkBotRead");
  await waitFor(() =>
    expect(computer.calls.some(({ method }) => method === "GetBotConversation")).toBe(true),
  );
  expect(marks()).toHaveLength(0);
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(marks()).toHaveLength(1));
  expect(marks()[0]?.input).toMatchObject({ conversationId: refunds.id, readSeq: 2 });
});

test("a message stands in the conversation before its computer answers, and stays one message", async () => {
  const { computer } = openPage({ conversation: refunds.id });
  await waitFor(async () => expect(await title()).toHaveTextContent("Refunds"));
  const release = computer.hold("SendBotMessage");
  await send("When is it paid back?");
  // In the same turn of the event loop as the press.
  expect(bubble("When is it paid back?")).toHaveAttribute("data-with-bot", "true");
  expect(line()).toBeUndefined();
  expect(await field()).toHaveValue("");
  const shown = bubble("When is it paid back?");
  await act(async () => release());
  await waitFor(() => expect(localStorage.getItem(OUTGOING)).toBeNull());
  expect(bubbles()).toHaveLength(1);
  // What the computer has takes its place without a new bubble.
  expect(bubble("When is it paid back?")).toBe(shown);
});

test("two messages in a row stay in their order while the first one arrives", async () => {
  const { computer } = openPage({ conversation: refunds.id });
  await waitFor(async () => expect(await title()).toHaveTextContent("Refunds"));
  const first = computer.hold("SendBotMessage");
  await send("One");
  await send("Two");
  expect(order()).toEqual(["One", "Two"]);
  // They go one after the other.
  expect(computer.asked("SendBotMessage")).toHaveLength(1);
  const second = computer.hold("SendBotMessage");
  await act(async () => first());
  await waitFor(() => expect(computer.asked("SendBotMessage")).toHaveLength(2));
  expect(order()).toEqual(["One", "Two"]);
  await act(async () => second());
  await waitFor(() => expect(localStorage.getItem(OUTGOING)).toBeNull());
  expect(order()).toEqual(["One", "Two"]);
});

test("a message that the computer refuses says so, and goes again as the same one", async () => {
  const { computer } = openPage({ conversation: refunds.id });
  await waitFor(async () => expect(await title()).toHaveTextContent("Refunds"));
  computer.failing.set(
    "SendBotMessage",
    new DaemonRpcError(StatusCode.FAILED_PRECONDITION, DOMAIN_CODES.BOT_PAUSED, "paused"),
  );
  await send("When is it paid back?");
  await write("A second question");
  await waitFor(() => expect(line()).toBe("Not sent. Iris is paused.Try againEditCancel"));
  expect(bubble("When is it paid back?")).toHaveAttribute("data-with-bot", "false");
  expect(await field()).toHaveValue("A second question");

  computer.failing.clear();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(localStorage.getItem(OUTGOING)).toBeNull());
  expect(line()).toBeUndefined();
  expect(bubbles()).toHaveLength(1);
  const [first, second] = operations(computer);
  expect(second).toBe(first);
});

test("a message whose answer was lost is found on the computer, and is there once", async () => {
  const { computer } = openPage({ conversation: refunds.id });
  await waitFor(async () => expect(await title()).toHaveTextContent("Refunds"));
  computer.losing.add("SendBotMessage");
  await send("When is it paid back?");
  await waitFor(() => expect(localStorage.getItem(OUTGOING)).toBeNull());
  expect(line()).toBeUndefined();
  expect(bubbles()).toHaveLength(1);
  expect(operations(computer)).toHaveLength(1);
});

const WAITS = "Waits for this computer. Kept in this browser and sent while Sigo is open.";
/** What this browser kept from before, in the conversation about refunds. */
const keep = (...messages: readonly (readonly [id: string, over?: object])[]) =>
  localStorage.setItem(
    OUTGOING,
    JSON.stringify(
      messages.map(([operationId, over]) =>
        Object.assign(
          {
            operationId,
            conversationId: refunds.id,
            opensConversation: false,
            text: operationId,
            attachments: [],
            afterSeq: 0,
            wantedAt: Date.now() - 60_000,
            progress: { state: "waiting" },
          },
          over,
        ),
      ),
    ),
  );
const order = () => bubbles().map((each) => each.textContent);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const atRefunds = async () =>
  waitFor(async () => expect(await title()).toHaveTextContent("Refunds"));

test("a message that got no answer waits, can be changed in its place, and goes by itself", async () => {
  const { computer } = openPage({ conversation: refunds.id });
  await atRefunds();
  computer.failing.set("SendBotMessage", new Error("Away"));
  computer.failing.set("GetBotConversation", new Error("Away"));
  await send("One");
  await send("Two");
  // The first may have arrived, so only the second can be changed.
  await waitFor(() => expect(line()).toBe(`${WAITS}EditCancel`));
  expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(1);
  await write("Half a thought");
  press("Edit");
  await waitFor(async () => expect(await field()).toHaveValue("Two"));
  expect(screen.getByText("Editing your message")).toBeVisible();
  // The computer is back: the first one goes, and not the one that is changed.
  const before = computer.asked("SendBotMessage").length;
  computer.failing.clear();
  await waitFor(() => expect(computer.asked("SendBotMessage")).toHaveLength(before + 1));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
  expect(computer.asked("SendBotMessage")).toHaveLength(before + 1);
  await send("Two, but shorter");
  await waitFor(() => expect(localStorage.getItem(OUTGOING)).toBeNull());
  expect(order()).toEqual(["One", "Two, but shorter"]);
  // The words that stood in the field are back.
  expect(await field()).toHaveValue("Half a thought");
  expect(line()).toBeUndefined();
}, 30_000);

test("a message whose owner leaves while changing it stays as it was, and goes", async () => {
  const { computer } = openPage({ conversation: refunds.id });
  await atRefunds();
  computer.failing.set("SendBotMessage", new Error("Away"));
  computer.failing.set("GetBotConversation", new Error("Away"));
  await send("Three");
  await send("Four");
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(1));
  press("Edit");
  await waitFor(async () => expect(await field()).toHaveValue("Four"));
  computer.failing.delete("GetBotConversation");
  await openRow("Coupons");
  await waitFor(async () => expect(await title()).toHaveTextContent("Coupons"));
  expect(await field()).toHaveValue("");
  computer.failing.clear();
  await waitFor(() => expect(localStorage.getItem(OUTGOING)).toBeNull());
  const texts = computer.asked("SendBotMessage").map(({ text }) => text);
  expect(texts.slice(-2)).toEqual(["Three", "Four"]);
}, 40_000);

test("a canceled message can be taken back until the next one is sent", async () => {
  keep(["One", { progress: { state: "not_sent", why: "refused" } }]);
  const { computer } = openPage({ conversation: refunds.id });
  await atRefunds();
  await waitFor(() => expect(order()).toEqual(["One"]));
  press("Cancel");
  await waitFor(() => expect(line()).toBe("CanceledUndo"));
  expect(bubbles()).toHaveLength(0);
  press("Undo");
  await waitFor(() => expect(localStorage.getItem(OUTGOING)).toBeNull());
  expect(order()).toEqual(["One"]);
  expect(operations(computer)).toEqual(["One"]);
});

test("what was canceled is gone once its owner goes on", async () => {
  keep(["One", { progress: { state: "not_sent", why: "refused" } }]);
  const { computer } = openPage({ conversation: refunds.id });
  await atRefunds();
  await waitFor(() => expect(order()).toEqual(["One"]));
  press("Cancel");
  await waitFor(() => expect(line()).toBe("CanceledUndo"));
  await send("Two");
  await waitFor(() => expect(localStorage.getItem(OUTGOING)).toBeNull());
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(computer.asked("SendBotMessage").map(({ text }) => text)).toEqual(["Two"]);
});

test("at a limit a message waits on the computer, where it can be changed and taken back", async () => {
  const { computer } = openPage(
    { conversation: refunds.id },
    { before: (mac) => mac.holdBack(refunds.id, { kind: "limit", codingPlan: "codex" }) },
  );
  await atRefunds();
  await send("One");
  await send("Two");
  const LIMIT = "Waits for your Codex plan";
  await waitFor(() => expect(line()).toBe(`${LIMIT}Use another modelEditCancel`));
  await waitFor(() => expect(order()).toEqual(["One", "Two"]));
  // The newest speaks for both, and each can be changed.
  expect(document.querySelectorAll('[data-slot="bot-message-line"]')).toHaveLength(1);
  fireEvent.click(screen.getAllByRole("button", { name: "Edit" }).at(-1)!);
  await waitFor(async () => expect(await field()).toHaveValue("Two"));
  await send("Two, but shorter");
  await waitFor(() => expect(order()).toEqual(["One", "Two, but shorter"]));
  fireEvent.click(screen.getAllByRole("button", { name: "Cancel" }).at(-1)!);
  await waitFor(() => expect(screen.getByText("Canceled")).toBeVisible());
  expect(order()).toEqual(["One"]);
  press("Undo");
  await waitFor(() => expect(order()).toEqual(["One", "Two, but shorter"]));
  expect(computer.asked("SendBotMessage")).toHaveLength(2);

  // The limit ends, and the computer goes on by itself.
  computer.holdBack(refunds.id);
  await waitFor(() => expect(line()).toBeUndefined());
  expect(computer.asked("SendBotMessage")).toHaveLength(2);
});

test("whoever leaves while changing a message on the computer lets it go unchanged", async () => {
  const { computer } = openPage(
    { conversation: refunds.id },
    { before: (mac) => mac.holdBack(refunds.id, { kind: "no_model" }) },
  );
  await atRefunds();
  await send("One");
  await waitFor(() => expect(line()).toBe("Waits until Iris has a modelEditCancel"));
  const asked = () =>
    computer
      .asked("ChangeWaitingMessages")
      .map(({ conversationId, change }) => [conversationId, (change as { case: string }).case]);
  press("Edit");
  await waitFor(async () => expect(await field()).toHaveValue("One"));
  await write("Something else");
  await back();
  await waitFor(() =>
    expect(asked()).toEqual([
      [refunds.id, "startEdit"],
      [refunds.id, "endEdit"],
    ]),
  );
});

test("a message in Main says what it waits for too", async () => {
  openPage({}, { before: (mac) => mac.holdBack(bot.id, { kind: "sign_in", codingPlan: "codex" }) });
  await send("One");
  await waitFor(() => expect(line()).toBe("Waits until you sign in to CodexEditCancel"));
});

test("old messages on the computer ask once, and a word answers for all of them", async () => {
  const reason = { kind: "paused" } as const;
  const { computer } = openPage(
    { conversation: refunds.id },
    { before: (mac) => mac.holdBack(refunds.id, reason) },
  );
  await atRefunds();
  await send("One");
  await send("Two");
  await waitFor(() => expect(line()).toBe("Waits until you resume IrisEditCancel"));
  act(() => computer.holdBack(refunds.id, reason, true));
  await screen.findByText("Do you still need these 2 answered?");
  press("Answer them");
  await waitFor(() => expect(screen.queryByText("Do you still need these 2 answered?")).toBeNull());
  expect(computer.asked("ChangeWaitingMessages").at(-1)).toMatchObject({
    change: { case: "stillWanted" },
  });
});

test("messages from before a reload go by themselves, in their order and under their numbers", async () => {
  keep(["one"], ["two"]);
  const { computer } = openPage({ conversation: coupons.id });
  await waitFor(async () => expect(await title()).toHaveTextContent("Coupons"));
  // Also while another conversation of the Bot is open.
  await waitFor(() => expect(localStorage.getItem(OUTGOING)).toBeNull());
  expect(bubbles()).toHaveLength(0);
  expect(operations(computer)).toEqual(["one", "two"]);
});

test("a page that was closed while it sent finds out what arrived, and sends only the rest", async () => {
  const sending = { progress: { state: "sending", since: Date.now() - 60_000 } };
  keep(["arrived", sending], ["lost", sending]);
  const { computer } = openPage(
    { conversation: refunds.id },
    { before: (each) => void each.wrote(refunds.id, "arrived", "turn-0", "arrived") },
  );
  await waitFor(() => expect(localStorage.getItem(OUTGOING)).toBeNull());
  await waitFor(() => expect(order()).toEqual(["arrived", "lost"]));
  expect(operations(computer)).toEqual(["lost"]);
});

test("messages older than six hours ask once before they go", async () => {
  const old = { wantedAt: Date.now() - 7.5 * 3_600_000 };
  keep(["one", old], ["two", old], ["three"]);
  const { computer } = openPage({ conversation: refunds.id });
  await atRefunds();
  const question = await screen.findByRole("status", {
    name: "Do you still need these 2 answered?",
  });
  expect(question).toHaveTextContent(
    "Your messages waited up to 7 hours for this computer, which is back now.",
  );
  expect(line()).toBeUndefined();
  expect(operations(computer)).toEqual([]);
  press("Answer them");
  await waitFor(() => expect(operations(computer)).toEqual(["one", "two", "three"]));
});

test("new words take the place of an old message", async () => {
  keep(["one", { wantedAt: Date.now() - 7 * 3_600_000 }], ["two"]);
  const { computer } = openPage({ conversation: refunds.id });
  await atRefunds();
  await screen.findByRole("status", { name: "Do you still need this answered?" });
  await send("Only the summary");
  await waitFor(() => expect(localStorage.getItem(OUTGOING)).toBeNull());
  expect(computer.asked("SendBotMessage").map(({ text }) => text)).toEqual([
    "Only the summary",
    "two",
  ]);
  expect(operations(computer)).toEqual(["one", "two"]);
});

test("a browser without room says that it does not keep the message", async () => {
  const { computer } = openPage({ conversation: refunds.id });
  await atRefunds();
  computer.failing.set("SendBotMessage", new Error("Away"));
  const write = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new DOMException("", "QuotaExceededError");
  });
  await send("When is it paid back?");
  await waitFor(() =>
    expect(line()).toMatch(
      /^Waits for this computer\. There is no room to keep it in this browser, so leave Sigo open\./,
    ),
  );
  write.mockRestore();
});

test("a new conversation that waits keeps its page, and its messages end in one conversation", async () => {
  const page = openPage({ conversation: "new" });
  await waitFor(async () => expect(await title()).toHaveTextContent("New conversation"));
  page.computer.losing.add("SendBotMessage");
  page.computer.failing.set("GetBotConversation", new Error("Away"));
  await send("Plan the launch");
  await send("And the budget");
  await waitFor(() => expect(line()).toBe(`${WAITS}EditCancel`));
  expect(order()).toEqual(["Plan the launch", "And the budget"]);
  page.computer.losing.clear();
  page.computer.failing.clear();
  await waitFor(() => expect(page.conversation()).toMatch(/^side_/));
  await waitFor(() => expect(order()).toEqual(["Plan the launch", "And the budget"]));
  expect(page.computer.titles().filter((name) => name === "Plan the launch")).toHaveLength(1);
  expect(
    page.computer.asked("SendBotMessage").map((input) => input["opensConversation"] ?? false),
  ).toEqual([true, false]);
});

test("a turn without an answer is told under its message and not in a card", async () => {
  const asked = createBotComputer(bot, [refunds]).wrote(refunds.id, "When is it paid back?");
  const { computer } = openPage(
    { conversation: refunds.id },
    {
      cards: [unanswered("card-failed", asked)],
      before: (each) => void each.wrote(refunds.id, "When is it paid back?"),
    },
  );
  await waitFor(() =>
    expect(line()).toBe(
      "No answer. Codex exited with code 1 before its first reply.Try againUse another model",
    ),
  );
  expect(bubble("When is it paid back?")).toHaveAttribute("data-with-bot", "true");
  expect(screen.queryByText("Iris did not get an answer")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(computer.asked("AnswerDecisionCard")).toMatchObject([{ cardId: "card-failed" }]),
  );
  expect(computer.asked("SendBotMessage")).toEqual([]);
});

test("a first message that arrives leaves the owner where they went meanwhile", async () => {
  const page = openPage();
  await newConversation();
  await waitFor(() => expect(page.conversation()).toBe("new"));
  const release = page.computer.hold("SendBotMessage");
  await send("Plan the launch");
  await write("And the budget");
  await openRow("Main conversation");
  await waitFor(() => expect(page.conversation()).toBeNull());
  await act(async () => release());
  // It is in the list, and what was typed after it is there too.
  await row("Plan the launch");
  expect(page.conversation()).toBeNull();
  expect(await title()).toHaveTextContent("Iris");
  await openRow("Plan the launch");
  await waitFor(async () => expect(await title()).toHaveTextContent("Plan the launch"));
  expect(await field()).toHaveValue("And the budget");
});

test("words typed while the first message is on its way stay in the field", async () => {
  const page = openPage({ conversation: "new" });
  await waitFor(async () => expect(await title()).toHaveTextContent("New conversation"));
  await row("Main conversation");
  const release = page.computer.hold("SendBotMessage");
  await send("Plan the launch");
  await write("And the budget");
  await act(async () => release());
  await waitFor(() => expect(page.conversation()).toMatch(/^side_/));
  await waitFor(async () => expect(await title()).toHaveTextContent("Plan the launch"));
  expect(await field()).toHaveValue("And the budget");
  await newConversation();
  await waitFor(() => expect(page.conversation()).toBe("new"));
  expect(await field()).toHaveValue("");
});

test("a read that fails behind an open conversation leaves its messages and its field", async () => {
  const { computer, queryClient } = openPage({ conversation: refunds.id });
  await waitFor(async () => expect(await title()).toHaveTextContent("Refunds"));
  await write("Half a thought");
  const before = computer.asked("GetBotConversation").length;
  computer.failing.set("GetBotConversation", new Error("Away"));
  act(() => void queryClient.invalidateQueries());
  await waitFor(() => expect(computer.asked("GetBotConversation").length).toBeGreaterThan(before));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(screen.queryByText("Could not read this conversation")).toBeNull();
  expect(await field()).toHaveValue("Half a thought");
});

test("a conversation that was deleted while this page was disconnected leads to Main, which says so", async () => {
  const page = openPage({ conversation: refunds.id });
  await waitFor(async () => expect(await title()).toHaveTextContent("Refunds"));
  await row("Coupons");
  // Something is held of it here, as after any message that came while it was open.
  act(() => void page.computer.says(refunds.id, "The second capture fails."));
  expect(await screen.findByText("The second capture fails.")).toBeVisible();
  page.computer.remove(refunds.id, "unseen");
  act(() => page.computer.disconnect());
  expect(
    await screen.findByText(
      "The conversation in this link no longer exists. This is the Main conversation.",
    ),
  ).toBeVisible();
  expect(await title()).toHaveTextContent("Iris");
  expect(page.conversation()).toBeNull();
});

test("what never reached a conversation that another device deleted is in the field of Main", async () => {
  keep(["Refund the second order"], ["Never mind", { progress: { state: "canceled" } }]);
  const gone = new DaemonRpcError(
    StatusCode.NOT_FOUND,
    DOMAIN_CODES.BOT_CONVERSATION_NOT_FOUND,
    "This conversation was deleted.",
  );
  const page = openPage(
    { conversation: refunds.id },
    { sides: [coupons], before: ({ failing }) => void failing.set("SendBotMessage", gone) },
  );
  expect(
    await screen.findByText(/^The conversation was deleted before your message reached it\./),
  ).toBeVisible();
  expect(page.conversation()).toBeNull();
  await waitFor(async () => expect(await field()).toHaveValue("Refund the second order"));
  expect(localStorage.getItem(OUTGOING)).toBeNull();
});

test("the row of a Bot that needs its owner opens the conversation that waits longest", async () => {
  const needs = { ...bot, needsYouCount: 2 };
  const page = openPage(
    { conversation: coupons.id },
    {
      of: needs,
      cards: [
        question("later", { conversationId: bot.id, createdAt: 2000 }),
        question("first", { conversationId: refunds.id, createdAt: 1000 }),
      ],
    },
  );
  await waitFor(async () => expect(await title()).toHaveTextContent("Coupons"));
  const sidebar = await screen.findByRole("complementary", { name: "Sidebar" });
  fireEvent.click(await within(sidebar).findByRole("link", { name: /^Iris/ }));
  await waitFor(() => expect(page.conversation()).toBe(refunds.id));
  expect(await title()).toHaveTextContent("Refunds");
});

test("a new name whose reply was lost stays when the computer took it", async () => {
  const { computer } = openPage({ conversation: refunds.id });
  await waitFor(async () => expect(await title()).toHaveTextContent("Refunds"));
  fireEvent.contextMenu(await row("Refunds"));
  fireEvent.click(await screen.findByRole("menuitem", { name: /^Rename/ }));
  const name = await screen.findByRole("textbox", { name: "Name of this conversation" });
  const release = computer.hold("RenameBotConversation");
  computer.failing.set("RenameBotConversation", new Error("The connection is gone."));
  fireEvent.change(name, { target: { value: "Money back" } });
  fireEvent.keyDown(name, { key: "Enter" });
  await waitFor(async () => expect(await title()).toHaveTextContent("Money back"));
  act(() => void computer.update(refunds.id, { title: "Money back", titleSource: "owner" }));
  await act(async () => release());
  expect(await screen.findByText("The computer did not reply. Try again.")).toBeVisible();
  expect(await title()).toHaveTextContent("Money back");
});

const lit = () => document.querySelector("[data-message][data-lit]");

test("a link to a message opens its conversation there, and the address forgets it", async () => {
  const page = openPage(
    { conversation: refunds.id, message: "2" },
    {
      before: (mac) => {
        mac.wrote(refunds.id, "Before");
        mac.says(refunds.id, "The port is 8443");
      },
    },
  );
  await waitFor(() => expect(lit()).toHaveTextContent("The port is 8443"));
  expect(document.activeElement).toBe(lit());
  await waitFor(() =>
    expect(new URLSearchParams(page.history.location.search).has("message")).toBe(false),
  );
  expect(page.conversation()).toBe(refunds.id);
});

test("a message that is gone is said to be gone, and no number is no message", async () => {
  openPage(
    { conversation: refunds.id, message: "70" },
    { before: (mac) => void mac.wrote(refunds.id, "Before") },
  );
  expect(await screen.findByText("The message in this link no longer exists.")).toBeVisible();
  expect(lit()).toBeNull();
});

test("a link that the Bot wrote leads to the message without leaving the page", async () => {
  const link = `https://app.example.com/computers/${MAC}/bots/${bot.id}?conversation=${refunds.id}&message=2`;
  const page = openPage(
    {},
    {
      before: (mac) => {
        mac.says(bot.id, `You decided it [there](${link}).`);
        mac.wrote(refunds.id, "Before");
        mac.says(refunds.id, "The port is 8443");
      },
    },
  );
  fireEvent.click(await screen.findByRole("link", { name: "there" }));
  await waitFor(() => expect(lit()).toHaveTextContent("The port is 8443"));
  expect(page.conversation()).toBe(refunds.id);
});
