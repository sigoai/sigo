import { createBotConversationStore } from "@sigo/bots/client";
import type { BotDecisionCardView } from "@sigo/bots/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { homeTasks } from "../bots/testing/home-tasks.ts";
import { iris } from "../bots/testing/iris.ts";
import { RoutineConversation } from "./routine-conversation.tsx";

test("a private Routine shows the reply and its question with a scoped reply field and no prompt", async () => {
  const scope = { botId: iris.id, conversationId: "conv_private" };
  const reply = vi.fn(() => ({
    items: [
      {
        ...scope,
        id: "msg_1",
        kind: "user_message",
        seq: 1,
        createdAt: 1,
        payloadJson: JSON.stringify({
          turnId: "turn_1",
          text: "Private instructions",
          source: { kind: "trusted_device" },
        }),
      },
      {
        ...scope,
        id: "msg_2",
        kind: "assistant_message",
        seq: 2,
        createdAt: 2,
        payloadJson: JSON.stringify({
          turnId: "turn_1",
          parts: [{ kind: "text", id: "part_1", text: "There are no new issues." }],
        }),
      },
    ],
    activeTurnJson: JSON.stringify({
      conversationId: scope.conversationId,
      turnId: "turn_2",
      startedAt: 4,
      parts: [],
    }),
    compactedThroughSeq: 0,
  }));
  const card: BotDecisionCardView = {
    ...scope,
    id: "card_1",
    turnId: "turn_1",
    kind: "question",
    status: "pending",
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    payload: { title: "Follow up", prompt: "Check again?", options: [], answerableOn: "typing" },
  };
  const conversation = createBotConversationStore(iris.id);
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <RoutineConversation
        target={homeTasks([], reply).target}
        conversation={conversation}
        bot={iris}
        skills={[]}
        online
        onAnswer={vi.fn()}
        block={undefined}
        answering={false}
        cards={[card]}
        selection={{
          name: "Triage",
          hit: {
            ...scope,
            id: "hit_1",
            routineId: "rtn_1",
            turnId: "turn_1",
            triggerKind: "schedule",
            triggerSummary: "Weekdays",
            manual: true,
            scheduledFor: 1,
            createdAt: 1,
            finishedAt: 2,
            tainted: false,
            pushSuppressedReason: null,
            state: { kind: "reported", report: "There are no new issues." },
          },
        }}
        waitsFor={{ kind: "computer" }}
        memory={{ documents: [], onOpen: vi.fn(), onUndo: undefined }}
        computerName="Studio"
        onChangeModel={vi.fn()}
        onStartFresh={vi.fn()}
        onShow={vi.fn()}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("There are no new issues.")).toBeVisible();
  expect(reply).toHaveBeenCalledWith(
    expect.objectContaining({ method: "GetBotConversation", input: scope }),
  );
  expect(screen.getByText("Check again?")).toBeVisible();
  expect(screen.queryByText("Private instructions")).toBeNull();
  await waitFor(() =>
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({ method: "MarkBotRead", input: { ...scope, readSeq: 2 } }),
    ),
  );
  expect(screen.getByRole("button", { name: "Message actions" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Stop Iris" }));
  await waitFor(() =>
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({ method: "StopBotTurn", input: { ...scope, turnId: "turn_2" } }),
    ),
  );
  const field = screen.getByPlaceholderText("Reply to Iris about this");
  fireEvent.change(field, { target: { value: "merge the second one" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() =>
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "SendBotMessage",
        input: expect.objectContaining({ ...scope, text: "merge the second one" }),
      }),
    ),
  );

  // The stream of the Bot's page adds to this conversation what is said in it, and nothing else.
  const said = (conversationId: string, seq: number, text: string) => ({
    kind: "conversation_item" as const,
    botId: iris.id,
    conversationId,
    revision: seq,
    item: {
      kind: "assistant_message" as const,
      id: `${conversationId}_${seq}`,
      botId: iris.id,
      conversationId,
      seq,
      turnId: "turn_2",
      parts: [{ kind: "text" as const, id: "reply", text }],
      createdAt: seq,
    },
  });
  act(() => {
    conversation.apply({
      kind: "snapshot",
      revision: 1,
      environmentId: iris.environmentId,
      bots: [iris],
      conversation: {
        bot: iris,
        outsideConversations: [],
        documents: [],
        decisionCards: [],
        activeTurns: [],
        conversations: [],
      },
    });
    conversation.apply(said(scope.conversationId, 3, "The second one is merged."));
    conversation.apply(said(iris.ownerConversationId, 3, "Said in the Main conversation."));
  });
  expect(screen.getByText("The second one is merged.")).toBeVisible();
  expect(screen.getByText("There are no new issues.")).toBeVisible();
  expect(screen.queryByText("Said in the Main conversation.")).toBeNull();
  // The stream says that no turn runs here any more.
  expect(screen.queryByRole("button", { name: "Stop Iris" })).toBeNull();
});

test("a Routine that had nothing to report says what it changed in Memory", async () => {
  const scope = { botId: iris.id, conversationId: "conv_quiet" };
  const reply = vi.fn(() => ({
    items: [
      {
        ...scope,
        id: "activity_1",
        kind: "activity_summary",
        seq: 2,
        createdAt: 2,
        payloadJson: JSON.stringify({
          turnId: "turn_1",
          label: "Worked for 3s",
          durationMs: 3000,
          entries: [{ kind: "memory_receipt", id: "change_1", after: "Ken is away", createdAt: 2 }],
        }),
      },
    ],
    compactedThroughSeq: 0,
  }));
  const onUndo = vi.fn();
  const memory = {
    kind: "memory" as const,
    fileName: "MEMORY.md" as const,
    content: "- Ken is away",
    updatedAt: 2,
    updatedBy: "bot" as const,
    undoableChanges: ["change_1"],
    undoneChanges: [],
  };
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <RoutineConversation
        target={homeTasks([], reply).target}
        conversation={createBotConversationStore(iris.id)}
        bot={iris}
        skills={[]}
        online
        onAnswer={vi.fn()}
        block={undefined}
        answering={false}
        cards={[]}
        memory={{ documents: [memory], onOpen: vi.fn(), onUndo }}
        selection={{
          name: "Triage",
          hit: {
            ...scope,
            id: "hit_1",
            routineId: "rtn_1",
            turnId: "turn_1",
            triggerKind: "schedule",
            triggerSummary: "Weekdays",
            manual: false,
            scheduledFor: 1,
            createdAt: 1,
            finishedAt: 2,
            tainted: false,
            pushSuppressedReason: null,
            state: { kind: "nothingToReport" },
          },
        }}
        waitsFor={{ kind: "computer" }}
        computerName="Studio"
        onChangeModel={vi.fn()}
        onStartFresh={vi.fn()}
        onShow={vi.fn()}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Ken is away")).toBeVisible();
  expect(screen.getByText(/Remembered:/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Undo: Ken is away" }));
  expect(onUndo).toHaveBeenCalledWith(expect.objectContaining({ id: "change_1" }));
});

test("offers to ask again for an answer that was withdrawn, and a fresh start once it is full", async () => {
  const scope = { botId: iris.id, conversationId: "conv_private", createdAt: 1 };
  const error = (id: string, payload: object) =>
    ({
      ...scope,
      id,
      kind: "error",
      status: "pending",
      version: 1,
      updatedAt: 1,
      payload: { title: id, summary: "It stopped.", ...payload },
    }) as BotDecisionCardView;
  const withdrawn = error("withdrawn", { cause: "model", retryItemId: "asked", turnId: "turn_2" });
  const full = error("full", { cause: "context_full" });
  const reply = () => ({
    items: [
      {
        ...scope,
        id: "answer",
        kind: "assistant_message",
        seq: 1,
        payloadJson: JSON.stringify({
          turnId: "turn_2",
          parts: [{ kind: "withdrawn", id: "text", text: "The old answer" }],
        }),
      },
    ],
    compactedThroughSeq: 0,
  });
  const [onAnswer, onStartFresh] = [vi.fn(), vi.fn()];
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <RoutineConversation
        target={homeTasks([], reply).target}
        conversation={createBotConversationStore(iris.id)}
        bot={iris}
        skills={[]}
        online
        onAnswer={onAnswer}
        block={undefined}
        answering={false}
        cards={[withdrawn, full]}
        memory={{ documents: [], onOpen: vi.fn(), onUndo: undefined }}
        selection={{
          name: "Triage",
          hit: {
            ...scope,
            id: "hit_1",
            routineId: "rtn_1",
            turnId: "turn_1",
            triggerKind: "schedule",
            triggerSummary: "Weekdays",
            manual: false,
            scheduledFor: 1,
            finishedAt: 2,
            tainted: false,
            pushSuppressedReason: null,
            state: { kind: "reported", report: "Done" },
          },
        }}
        waitsFor={{ kind: "computer" }}
        computerName="Studio"
        onChangeModel={vi.fn()}
        onStartFresh={onStartFresh}
        onShow={vi.fn()}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("The old answer")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(onAnswer).toHaveBeenCalledWith(withdrawn, { decision: "retry" });
  // The answer says it, so no card does.
  expect(screen.queryByText("Iris did not get an answer")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Start fresh\u2026" }));
  expect(onStartFresh).toHaveBeenCalledWith(full);
});
