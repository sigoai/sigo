import { createBotConversationStore } from "@sigo/bots/client";
import type { BotActivityEntry, BotDocument } from "@sigo/bots/contract";
import { noOutgoing } from "@sigo/bots/testing";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

function timeline(entries: readonly BotActivityEntry[], over: Partial<TimelineMemory> = {}) {
  const memory = {
    documents: irisDocuments,
    onOpen: vi.fn(),
    onUndo: vi.fn(),
    ...over,
  };
  render(
    <BotChatTimeline
      outgoing={noOutgoing}
      waiting={fieldWith("")}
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
