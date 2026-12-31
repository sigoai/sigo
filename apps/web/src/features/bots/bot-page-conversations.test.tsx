// Which conversation of a Bot stands on its page (SIGO-1474), from address to address: the real routes, the real page and
// the real client, against a computer that keeps the conversations.
import type { AccountSession } from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import type { BotConversationSummary, BotDecisionCardView } from "@sigo/bots/contract";
import { createBotComputer, sideConversation } from "@sigo/bots/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createAppRouter } from "../../router.tsx";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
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

function openPage(
  search: Readonly<Record<string, string>> = {},
  {
    sides = [refunds, coupons],
    cards = [],
    of = bot,
  }: {
    readonly sides?: readonly BotConversationSummary[];
    readonly cards?: readonly BotDecisionCardView[];
    readonly of?: typeof bot;
  } = {},
) {
  const computer = createBotComputer(of, sides, cards);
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

test("a failed send keeps both that message and a newer draft", async () => {
  const { computer } = openPage({ conversation: refunds.id });
  await waitFor(async () => expect(await title()).toHaveTextContent("Refunds"));
  computer.failing.set("SendBotMessage", new Error("Away"));
  const release = computer.hold("SendBotMessage");
  await send("When is it paid back?");
  await write("A second question");
  await act(async () => release());
  expect(await screen.findByText("Not sent. Try again.")).toBeVisible();
  expect(await field()).toHaveValue("When is it paid back?\nA second question");
});

test("a message that failed after the owner went on is back in the conversation it was written in", async () => {
  const { computer } = openPage({ conversation: refunds.id });
  await waitFor(async () => expect(await title()).toHaveTextContent("Refunds"));
  await row("Coupons");
  computer.failing.set("SendBotMessage", new Error("Away"));
  const release = computer.hold("SendBotMessage");
  await send("When is it paid back?");
  await openRow("Coupons");
  await waitFor(async () => expect(await title()).toHaveTextContent("Coupons"));
  await write("About coupons");
  await act(async () => release());
  expect(await screen.findByText("Not sent. Try again.")).toBeVisible();
  expect(await field()).toHaveValue("About coupons");
  await openRow("Refunds");
  await waitFor(async () => expect(await field()).toHaveValue("When is it paid back?"));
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
