import { createBotConversationStore } from "@sigo/bots/client";
import type { BotActivityEntry, BotDocument } from "@sigo/bots/contract";
import { noOutgoing } from "@sigo/bots/testing";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

function timeline(entries: readonly BotActivityEntry[], over: Partial<TimelineMemory> = {}) {
  const memory = {
    documents: irisDocuments,
    onOpen: vi.fn(),
    onForget: vi.fn(),
    ...over,
  };
  render(
    <BotChatTimeline
      outgoing={noOutgoing}
      onEditMessage={vi.fn()}
      onRetryCard={vi.fn()}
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
