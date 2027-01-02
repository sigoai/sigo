import { createBotConversationStore } from "@sigo/bots/client";
import type { BotActivityEntry, BotDocument, UnansweredCard } from "@sigo/bots/contract";
import { noOutgoing } from "@sigo/bots/testing";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { expect, test, vi } from "vitest";

import { BotChatTimeline } from "./bot-chat-timeline.tsx";
import type { TimelineMemory } from "./bot-memory-lines.tsx";
import { fieldWith } from "./testing/chat-bottom.ts";
import { iris, irisDocuments } from "./testing/iris.ts";

const receipt = {
  kind: "memory_receipt",
  id: "receipt",
  after: "Use pnpm",
  createdAt: 2,
} as const;

const MEMORY = { documents: irisDocuments, onOpen: vi.fn(), onUndo: vi.fn() };

function chat(over: Partial<ComponentProps<typeof BotChatTimeline>>) {
  return (
    <BotChatTimeline
      outgoing={noOutgoing}
      waiting={fieldWith("")}
      onRetryCard={vi.fn()}
      onOpenTask={() => undefined}
      timelineRef={{ current: null }}
      items={[]}
      bot={iris}
      cardsById={new Map()}
      memory={MEMORY}
      activeTurn={null}
      taskCards={null}
      conversation={createBotConversationStore(iris.id)}
      environmentId={iris.environmentId}
      hasEarlierMessages={false}
      loadingEarlier={false}
      onLoadEarlier={vi.fn()}
      onOpenOutside={vi.fn()}
      reach={{
        target: { environmentKey: "env", rpc: createFakeRpcClient(() => ({})) },
        online: true,
        computerName: "Mac mini",
      }}
      onChangeModel={vi.fn()}
      {...over}
    />
  );
}

function timeline(
  entries: readonly BotActivityEntry[],
  over: Partial<TimelineMemory> = {},
  props: Partial<ComponentProps<typeof BotChatTimeline>> = {},
) {
  const memory = { ...MEMORY, onOpen: vi.fn(), onUndo: vi.fn(), ...over };
  const items = [
    {
      kind: "activity_summary",
      id: "a",
      botId: iris.id,
      conversationId: iris.id,
      seq: 1,
      turnId: "t",
      label: "Worked for 4s",
      durationMs: 4_000,
      entries,
      createdAt: 1,
    },
  ] as const;
  render(chat({ items, memory, ...props }));
  return memory;
}

const undo = () => screen.queryByRole("button", { name: /^Undo/ });
const memory = (over: Partial<BotDocument>) => ({
  documents: [{ ...irisDocuments[1]!, ...over }],
});

test("what the Bot remembered stands in the conversation, opens Memory and can be undone", async () => {
  const { onOpen, onUndo } = timeline([receipt], memory({ undoableChanges: ["receipt"] }));
  expect(screen.getByText("Remembered:", { exact: false })).toBeVisible();
  expect(screen.queryByText("Worked for 4s")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Use pnpm" }));
  expect(onOpen).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole("button", { name: "Undo: Use pnpm" }));
  expect(onUndo).toHaveBeenCalledExactlyOnceWith(receipt);
});

test("a correction shows the old words struck through, and a note that is gone is named", () => {
  timeline([
    { ...receipt, id: "b", before: "Release on Fridays", after: "Release on Thursdays" },
    { kind: "memory_receipt", id: "c", before: "Ken is away", createdAt: 3 },
  ]);
  const [corrected, forgot] = document.querySelectorAll('[data-slot="bot-memory-change"]');
  expect(corrected).toHaveTextContent("Corrected: Release on Fridays Release on Thursdays");
  expect(screen.getByText("Release on Fridays").tagName).toBe("S");
  expect(forgot).toHaveTextContent("Forgot: Ken is away");
});

test("a change that was undone says so, and one that was changed since has no Undo", () => {
  timeline([receipt], memory({ undoneChanges: ["receipt"] }));
  expect(screen.getByText("Undone:", { exact: false })).toBeVisible();
  expect(undo()).toBeNull();
});

test("more than three changes are one line that opens Memory", async () => {
  const many = ["1", "2", "3", "4", "5"].map((id) => Object.assign({}, receipt, { id }));
  const { onOpen } = timeline(many);
  expect(screen.getByText("Remembered 5 things")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Show" }));
  expect(onOpen).toHaveBeenCalledOnce();
});

test("nothing can be undone while the computer is away", () => {
  timeline([receipt], { ...memory({ undoableChanges: ["receipt"] }), onUndo: undefined });
  expect(undo()).toBeNull();
});

const SUMMARY_FAILED =
  "Iris could not sum up the older messages. Nothing is lost, but its answers are slower until it can.";

test("a failed summary says what it means and can be tried again", async () => {
  const onTryAgain = vi.fn();
  timeline([], {}, { failedSummary: { trying: false, onTryAgain } });
  expect(screen.getByRole("status")).toHaveTextContent(SUMMARY_FAILED);
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(onTryAgain).toHaveBeenCalledOnce();
});

test("nothing is said of a summary while it is tried in a turn, and no button stands there without the computer", () => {
  const failedSummary = { trying: false, onTryAgain: undefined };
  const activeTurn = { conversationId: iris.id, turnId: "now", startedAt: 1, parts: [] };
  timeline([], {}, { failedSummary, activeTurn });
  expect(screen.queryByText(SUMMARY_FAILED)).toBeNull();
  timeline([], {}, { failedSummary });
  expect(screen.getByText(SUMMARY_FAILED)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("messages without room are outlined, and only the newest says what it waits for", () => {
  const said = (id: string, seq: number) =>
    ({
      kind: "user_message",
      id,
      botId: iris.id,
      conversationId: iris.id,
      seq,
      turnId: `turn_${id}`,
      text: `Words of ${id}`,
      source: { kind: "trusted_device" },
      createdAt: seq,
    }) as const;
  const card = (id: string, createdAt: number) =>
    ({
      id: `card_${id}`,
      botId: iris.id,
      conversationId: iris.id,
      kind: "error",
      status: "pending",
      version: 1,
      payload: {
        title: "This conversation is full",
        summary: "No room.",
        cause: "context_full",
        retryItemId: id,
      },
      createdAt,
      updatedAt: createdAt,
    }) as const;
  const cards = [card("older", 2), card("newer", 3)];
  timeline(
    [],
    {},
    {
      items: [said("answered", 1), said("older", 2), said("newer", 3)],
      cardsById: new Map(cards.map((each) => [each.id, each])),
      failedSummary: { trying: false, onTryAgain: vi.fn() },
      waiting: {
        find: (id) => (id === "answered" ? undefined : { id, text: id, for: { kind: "room" } }),
        isCanceled: () => false,
        shows: (id) => (id === "newer" ? "line" : "beside"),
        act: vi.fn(),
      },
    },
  );
  const bubbles = [...document.querySelectorAll("[data-slot=bot-user-message]")];
  expect(bubbles.map((bubble) => bubble.getAttribute("data-with-bot"))).toEqual([
    "true",
    "false",
    "false",
  ]);
  const lines = screen.getAllByText("Waits until there is room");
  expect(lines).toHaveLength(1);
  expect(bubbles[2]?.parentElement?.nextElementSibling).toContainElement(lines[0]!);
  // The card at the bottom says the rest.
  expect(screen.queryByText(SUMMARY_FAILED)).toBeNull();
});

const SAID = { botId: iris.id, conversationId: iris.id, turnId: "t", createdAt: 1 };
const card: UnansweredCard = {
  id: "card",
  botId: iris.id,
  conversationId: iris.id,
  kind: "error",
  status: "pending",
  version: 1,
  createdAt: 1,
  updatedAt: 1,
  payload: {
    title: "Claude Code stopped before answering",
    summary: "The agent used a tool outside this turn.",
    cause: "model",
    turnId: "t",
    retryItemId: "ask",
  },
};

test("a withdrawn answer stays, struck through, says why and can be asked for again", async () => {
  const onRetryCard = vi.fn();
  const items = [
    {
      ...SAID,
      kind: "assistant_message",
      id: "reply",
      seq: 1,
      parts: [{ kind: "withdrawn", id: "reply", text: "I posted it in #eng." }],
    },
  ] as const;
  const { rerender } = render(chat({ items, onRetryCard, cardsById: new Map([["card", card]]) }));
  expect(screen.getByText("I posted it in #eng.").closest("del")).toBeVisible();
  expect(
    screen.getByText("Iris used something it is not allowed to use, so do not rely on this.", {
      exact: false,
    }),
  ).toHaveTextContent(/^Withdrawn\. Iris used/);
  expect(screen.queryByRole("button", { name: /copy/i })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(onRetryCard).toHaveBeenCalledExactlyOnceWith(card);
  rerender(chat({ items, onRetryCard }));
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("Stopped stands under the answer once, and by itself when nothing was written", () => {
  const stopped = {
    ...SAID,
    kind: "system_notice",
    id: "stop",
    seq: 2,
    code: "stopped",
    text: "Stopped",
  } as const;
  const reply = {
    ...SAID,
    kind: "assistant_message",
    id: "reply",
    seq: 1,
    parts: [{ kind: "text", id: "reply", text: "Once upon" }],
  } as const;
  const { rerender } = render(chat({ items: [reply, stopped] }));
  const answer = document.querySelector('[data-slot="bot-assistant-message"]');
  expect(answer).toHaveTextContent("Once uponStopped");
  expect(screen.getAllByText("Stopped")).toHaveLength(1);
  rerender(chat({ items: [stopped] }));
  expect(screen.getAllByText("Stopped")).toHaveLength(1);
});
