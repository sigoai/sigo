import { expect, test } from "vitest";

import type { BotDecisionCardView, LocalTask } from "../contract.ts";
import { newBotCard } from "../testing/index.ts";
import { askReply, asksInCard, waitingAsks, type BotAsk } from "./bot-asks.ts";
import type { LocalTaskCard } from "./local-task-cards.ts";

const base = { botId: "iris", status: "pending", version: 1, updatedAt: 0 } as const;

const question = (id: string, createdAt: number, status: "pending" | "answered" = "pending") =>
  ({
    ...base,
    id,
    createdAt,
    status,
    kind: "question",
    payload: { title: "Which one?", prompt: "Which one?", options: [] },
  }) satisfies BotDecisionCardView;

const approval = (id: string, createdAt: number) =>
  ({
    ...base,
    id,
    createdAt,
    kind: "guardrail",
    payload: {
      title: "Merge to main",
      ruleId: "merge_main",
      ruleLabel: "Merge",
      actionCommand: "git merge",
    },
  }) satisfies BotDecisionCardView;

const lostTurn = (createdAt: number) =>
  ({
    ...base,
    id: "turn",
    createdAt,
    kind: "error",
    payload: { title: "No answer", cause: "model", summary: "It did not answer." },
  }) as BotDecisionCardView;

function failure(taskId: string, endedAt: number, kind: "lost" | "gave_up" = "lost", open = true) {
  const task: LocalTask = {
    id: taskId,
    botId: "iris",
    title: taskId,
    description: "",
    checklist: [],
    requirementsVersion: 1,
    state: "needs_you",
    attempts: [
      {
        id: `${taskId}-a`,
        state: "lost",
        origin: "dispatched",
        requirementsVersion: 1,
        createdAt: 1,
        startedAt: 1,
        endedAt,
      },
    ],
    revisions: [],
    openDecisions: [],
    keptWorktrees: [],
    agentRequests: [],
  };
  return {
    kind: "failure",
    key: `failure:${taskId}`,
    task,
    attemptId: `${taskId}-a`,
    open,
    view: {
      cause: { kind, taskTitle: taskId, tries: 1 },
      waiting: "1m",
      state: { state: "open", delivery: { state: "idle" } },
    },
  } as unknown as LocalTaskCard;
}

const keys = (asks: readonly BotAsk[]) => asks.map(({ key }) => key);

test("the one that waits longest is asked first, of the Bot and of its agents alike", () => {
  const asks = waitingAsks(
    [question("late", 30), approval("early", 10), question("over", 5, "answered")],
    [failure("task", 20), failure("settled", 1, "lost", false)],
    { answering: false },
  );
  expect(keys(asks)).toEqual(["early", "failure:task", "late"]);
});

test("what the Bot only offers does not hide what holds up its work", () => {
  const services = {
    ...base,
    id: "services",
    createdAt: 1,
    kind: "setting",
    payload: {
      title: "Connect services",
      prompt: "Connect a service now.",
      settingKind: "connect",
      primaryLabel: "Done",
      secondaryLabel: "Later",
    },
  } as BotDecisionCardView;
  const asks = waitingAsks([services, approval("merge", 10)], [], { answering: true });
  expect(keys(asks)).toEqual(["merge", "services"]);
});

test("a proposal gives way to an approval and takes ordinary messages", () => {
  const asks = waitingAsks([newBotCard, approval("merge", 2000)], [], { answering: false });
  expect(keys(asks)).toEqual(["merge", newBotCard.id]);
  expect(
    askReply({ key: newBotCard.id, since: 1000, from: "bot", card: newBotCard }),
  ).toBeUndefined();
});

test("the Task that the person went to is asked before older ones", () => {
  const cards = [failure("old", 10), failure("mine", 40)];
  expect(
    keys(waitingAsks([question("q", 1)], cards, { answering: false, taskId: "mine" })),
  ).toEqual(["failure:mine", "q", "failure:old"]);
});

test("a turn without an answer is no next step any more once the Bot answers again", () => {
  expect(keys(waitingAsks([lostTurn(1)], [], { answering: false }))).toEqual(["turn"]);
  expect(waitingAsks([lostTurn(1)], [], { answering: true })).toEqual([]);
});

test("a message says itself that it has no answer, unless only the page of a Task shows it", () => {
  const unanswered = (id: string, inTaskConversation: boolean): BotDecisionCardView => ({
    ...base,
    id,
    createdAt: 1,
    inTaskConversation,
    kind: "error",
    payload: {
      title: "No answer",
      cause: "model",
      summary: "It did not answer.",
      retryItemId: "item",
    },
  });
  const cards = [unanswered("main", false), unanswered("task", true)];
  expect(keys(asksInCard(cards, [], { answering: false }))).toEqual(["task"]);
});

test("the words in the field go to what is asked above it", () => {
  const [approvalAsk] = waitingAsks([approval("a", 1)], [], { answering: false });
  const [questionAsk] = waitingAsks([question("q", 1)], [], { answering: false });
  const [gaveUp] = waitingAsks([], [failure("t", 1, "gave_up")], { answering: false });
  const [turn] = waitingAsks([lostTurn(1)], [], { answering: false });
  if (!approvalAsk || !questionAsk || !gaveUp || !turn) throw new Error("nothing asked");

  const decline = askReply(approvalAsk);
  // Words instead of a press are never an approval.
  expect(decline?.to === "bot" && decline.answer("Use staging")).toEqual({
    decision: "reject",
    note: "Use staging",
  });
  expect(askReply(questionAsk)?.to).toBe("bot_question");
  const tell = askReply(gaveUp);
  expect(tell?.placeholder).toBe("Say what to try next");
  expect(tell?.to === "task" && tell.answer("Try the beta")).toEqual({
    kind: "tell",
    text: "Try the beta",
  });
  // It asks for a press only, so words stay an ordinary message.
  expect(askReply(turn)).toBeUndefined();
});
