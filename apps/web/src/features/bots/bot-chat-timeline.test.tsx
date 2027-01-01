import { createBotConversationStore } from "@sigo/bots/client";
import type { BotActivityEntry, BotDocument } from "@sigo/bots/contract";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { expect, test, vi } from "vitest";

import { BotChatTimeline, type TimelineMemory } from "./bot-chat-timeline.tsx";
import { iris, irisDocuments } from "./testing/iris.ts";

const receipt = {
  kind: "memory_receipt",
  id: "receipt",
  summary: "Updated MEMORY.md",
  addedLine: "- Use pnpm",
  createdAt: 2,
} as const;

function timeline(
  entries: readonly BotActivityEntry[],
  over: Partial<TimelineMemory> = {},
  props: Partial<ComponentProps<typeof BotChatTimeline>> = {},
) {
  const memory = {
    documents: irisDocuments,
    onOpen: vi.fn(),
    onForget: vi.fn(),
    ...over,
  };
  render(
    <BotChatTimeline
      onOpenTask={() => undefined}
      timelineRef={{ current: null }}
      items={[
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
      ]}
      bot={iris}
      cardsById={new Map()}
      memory={memory}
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
      {...props}
    />,
  );
  return memory;
}

const undo = () => screen.queryByRole("button", { name: "Undo: forget Use pnpm" });

test("what the Bot remembered stands in the conversation, opens Memory and can be undone", async () => {
  const { onOpen, onForget } = timeline([receipt]);
  expect(screen.getByText("Remembered:")).toBeVisible();
  expect(screen.queryByText("Worked for 4s")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Use pnpm" }));
  expect(onOpen).toHaveBeenCalledOnce();
  await userEvent.click(undo()!);
  expect(onForget).toHaveBeenCalledExactlyOnceWith(receipt);
});

test("a line that was changed or removed since has no Undo", () => {
  const changed: BotDocument = { ...irisDocuments[1]!, content: "- Use pnpm, never npm" };
  timeline([receipt], { documents: [changed] });
  expect(screen.getByRole("button", { name: "Use pnpm" })).toBeVisible();
  expect(undo()).toBeNull();
});

test("nothing can be undone while the computer is away", () => {
  timeline([receipt], { onForget: undefined });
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
    },
  );
  const bubbles = [...document.querySelectorAll("[data-slot=bot-user-message]")];
  expect(bubbles.map((bubble) => bubble.classList.contains("bg-fill-regular"))).toEqual([
    true,
    false,
    false,
  ]);
  const lines = screen.getAllByText("Waits until there is room");
  expect(lines).toHaveLength(1);
  expect(lines[0]?.parentElement).toHaveTextContent("Words of newer");
  // The card at the bottom says the rest.
  expect(screen.queryByText(SUMMARY_FAILED)).toBeNull();
});
