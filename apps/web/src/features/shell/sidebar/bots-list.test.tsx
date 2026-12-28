import type { BotSummary } from "@sigo/bots/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { BotsList, type AccountBotList } from "./bots-list.tsx";

const bot = (id: string, name: string): BotSummary => ({
  id,
  environmentId: "env-1",
  name,
  avatar: { seed: 1, tone: 1 },
  preset: "blank",
  responsibility: "",
  status: "active",
  runtime: "local",
  agentDriver: "claude-code",
  createdAt: 1,
  updatedAt: 1,
  lastActivityAt: 1,
  lastMessagePreview: "",
  lastMessageSeq: 0,
  readSeq: 0,
  unread: false,
  needsYouCount: 0,
  inProgressCount: 0,
  pausedAt: null,
  soulUpdatedAt: 1,
  soulUpdatedBy: "user",
  memoryUpdatedAt: 1,
  memoryUpdatedBy: "user",
  memoryNoteCount: 0,
  ownerConversationId: `conv_${id}`,
  autonomyLevel: "answer_for_me",
  guardrails: [],
});

const EMPTY: AccountBotList = {
  bots: [],
  asks: [],
  work: [],
  ownTasks: [],
  presenceByEnv: new Map(),
  unavailable: [],
  status: "ready",
  retry: () => undefined,
  onNewBot: () => undefined,
  onDelete: () => undefined,
};

async function show(list: Partial<AccountBotList>) {
  const rootRoute = createRootRouteWithContext<Record<string, never>>()({
    component: () => (
      <QueryClientProvider client={createTestQueryClient()}>
        <BotsList list={{ ...EMPTY, ...list }} selected={undefined} onOpenTask={() => undefined} />
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: {},
  });
  render(<RouterProvider router={router} />);
  await screen.findByRole("region", { name: "Bots" });
  return router;
}

const ask = (asking: BotSummary) => ({
  environmentId: "env-1",
  botId: asking.id,
  bot: asking,
  since: 1,
  text: "Add an index?",
});

beforeEach(() => localStorage.clear());

test("New Bot calls onNewBot", async () => {
  const onNewBot = vi.fn();
  await show({ onNewBot });
  fireEvent.click(screen.getByRole("button", { name: "New Bot" }));
  expect(onNewBot).toHaveBeenCalledOnce();
});

test("a hidden Bot leaves the list, comes back when it asks, and is found again", async () => {
  await show({ bots: [bot("b1", "Nova"), bot("b2", "Iris")] });
  const hide = async (name: RegExp) => {
    fireEvent.contextMenu(screen.getByRole("link", { name }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Hide" }));
  };
  await hide(/^Nova/);
  expect(screen.queryByRole("link", { name: /^Nova/ })).toBeNull();
  expect(screen.getByRole("link", { name: /^Iris/ })).toBeVisible();

  await hide(/^Iris/);
  fireEvent.click(await screen.findByRole("button", { name: "Show hidden Bots" }));
  expect(screen.getAllByRole("link")).toHaveLength(2);
});

test("a hidden Bot that asks is listed: the count always leads to a row", async () => {
  await show({ bots: [bot("b1", "Nova")] });
  fireEvent.contextMenu(screen.getByRole("link", { name: /^Nova/ }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Hide" }));
  document.body.replaceChildren();
  await show({ bots: [bot("b1", "Nova")], asks: [ask(bot("b1", "Nova"))] });
  expect(screen.getByRole("link", { name: /^Nova.*Add an index\?$/ })).toBeVisible();
});

test("Delete is off while the computer of the Bot is offline, and says so", async () => {
  const presence = {
    environmentId: "env-1",
    computerName: "Studio",
    offline: true,
    isCloud: false,
    queuedCount: 0,
    quotaExhausted: false,
  };
  await show({
    bots: [bot("b1", "Nova")],
    presenceByEnv: new Map([["env-1", presence]]),
  });
  const row = screen.getByRole("link", { name: /^Nova.*Studio is offline$/ });
  fireEvent.contextMenu(row);
  const item = await screen.findByRole("menuitem", { name: /^Delete.*Computer offline$/ });
  expect(item).toHaveAttribute("aria-disabled", "true");
});

test("the first Bot of a computer opens its page (DeskBotNew state=first)", async () => {
  const router = await show({
    firstBot: { environmentId: "env-1", bot: { name: "Nova", avatar: { seed: 5, tone: 5 } } },
  });
  fireEvent.click(screen.getByRole("link", { name: /^Nova.*Nothing to do$/ }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/computers/env-1/bots"));
});

describe("Bots of a computer that is online but cannot serve them", () => {
  test.each([
    ["failing", []],
    ["needsFix", ["Run sigo doctor on Mac mini to fix it."]],
    ["needsUpdate", ["Update Sigo on Mac mini to use them."]],
  ] as const)("%s says what to do from a browser and tries again", async (problem, notes) => {
    const retry = vi.fn();
    await show({
      unavailable: [{ environmentId: "env-1", computerName: "Mac mini", problem, retry }],
    });
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Bots unavailable");
    expect([...status.querySelectorAll("p")].map((note) => note.textContent)).toEqual(notes);
    // An empty list would claim that there are no Bots yet.
    expect(screen.queryByText("They work while you are away.")).toBeNull();
    fireEvent.click(within(status).getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  test("another computer that did not answer still says so, with its own next step", async () => {
    const retryUnavailable = vi.fn();
    const retry = vi.fn();
    await show({
      status: "failed",
      retry,
      unavailable: [
        {
          environmentId: "env-1",
          computerName: "Mac mini",
          problem: "failing",
          retry: retryUnavailable,
        },
      ],
    });
    const [unavailable, failed] = screen.getAllByRole("status");
    expect(unavailable).toHaveTextContent("Bots unavailable");
    expect(failed).toHaveTextContent("Could not load your Bots");
    fireEvent.click(within(failed!).getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(retryUnavailable).not.toHaveBeenCalled();
  });
});
