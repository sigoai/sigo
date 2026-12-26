import { BOT_CONVERSATION_PROTOCOL_VERSION } from "@sigo/bots/contract";
import { useBotConversationSubscription, useLocalTaskDecisions } from "@sigo/bots/headless";
import {
  AgentRequestKind,
  AgentRequestState,
  ChangedFileKind,
  ChecklistFinding,
  DaemonRpcError,
  DeliveryReviewState,
  LocalTaskState,
  StatusCode,
  TaskAttemptState,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";

import { BotLocalTaskCards } from "./bot-local-task-cards.tsx";

const attempt = {
  id: "a1",
  state: TaskAttemptState.DELIVERED,
  requirementsVersion: 1,
  createdAt: 1000,
  startedAt: 2000,
  endedAt: 3000,
};
const task = {
  id: "t1",
  botId: "bot_a",
  title: "Fix the login page",
  description: "",
  checklist: [],
  requirementsVersion: 1,
  state: LocalTaskState.NEEDS_YOU,
  attempts: [attempt],
  revisions: [
    { number: 1, attemptId: "a1", review: DeliveryReviewState.OPEN, summary: "Fixed **it**" },
  ],
  openDecisions: [{ decision: { case: "reviewRevision", value: 1 } }],
};
const working = {
  ...task,
  state: LocalTaskState.WORKING,
  attempts: [{ ...attempt, state: TaskAttemptState.RUNNING, endedAt: undefined }],
  revisions: [],
  openDecisions: [],
};
const failed = {
  ...working,
  state: LocalTaskState.NEEDS_YOU,
  attempts: [{ ...attempt, state: TaskAttemptState.LOST, endingNote: "Could not start codex" }],
  openDecisions: [{ decision: { case: "failedAttemptId", value: "a1" } }],
};

const question = {
  id: "q1",
  attemptId: "a1",
  kind: AgentRequestKind.QUESTION,
  state: AgentRequestState.WAITS_FOR_OWNER,
  questions: [
    {
      text: "Which color?",
      several: false,
      options: [{ label: "Red" }, { label: "Blue" }],
      ownWords: true,
    },
    { text: "Which sizes?", several: true, options: [{ label: "S" }, { label: "M" }] },
  ],
};
const asking = {
  ...working,
  state: LocalTaskState.NEEDS_YOU,
  openDecisions: [{ decision: { case: "questionRequestId", value: "q1" } }],
  agentRequests: [question],
};

const DECISIONS = new Set([
  "AcceptDelivery",
  "RequestDeliveryChanges",
  "AnswerTaskFailure",
  "AnswerAgentRequest",
  "DecideAgentGuardrail",
  "CorrectAgentAnswer",
]);

type Answer = object | Error;

/** The cards of one Bot on a computer that holds `tasks` and tells of every change. */
function showCards(first: Answer) {
  let listed = first;
  let decided: Answer = first;
  const sent: unknown[] = [];
  let reads = 0;
  let push: ((frame: object) => void) | undefined;
  const event = (kind: string, revision: number) => ({
    kind,
    revision,
    eventJson: JSON.stringify({
      kind,
      revision,
      protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
      environmentId: "env",
      bots: [],
    }),
  });
  const answer = (value: Answer) => {
    if (value instanceof Error) throw value;
    return value;
  };
  const rpc = createFakeRpcClient(
    ({ method, input }) => {
      if (method === "ListLocalTasks") {
        reads += 1;
        return { tasks: [answer(listed)] };
      }
      if (method === "ReadDeliveryChange") {
        return {
          result: { case: "patch", value: `+fixed **${(input as { path: string }).path}**` },
        };
      }
      if (DECISIONS.has(method)) {
        sent.push({ method, ...input });
        return { task: answer(decided) };
      }
      return new Promise(() => undefined);
    },
    async function* ({ method, signal }) {
      expect(method).toBe("StreamBots");
      const frames: object[] = [event("snapshot", 1)];
      let wake: () => void = () => undefined;
      signal?.addEventListener("abort", () => wake(), { once: true });
      push = (frame) => {
        frames.push(frame);
        wake();
      };
      for (;;) {
        if (signal?.aborted) return;
        yield* frames.splice(0);
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  );
  const target = {
    environmentKey: "env",
    environmentId: "env",
    rpc,
    snapshots: {
      readBots: () => Promise.reject(new Error("offline")),
      readConversation: () => Promise.reject(new Error("offline")),
    },
  } as unknown as Parameters<typeof useLocalTaskDecisions>[0];
  let operations = 0;
  function Cards() {
    useBotConversationSubscription(target, "bot_a", {});
    const tasks = useLocalTaskDecisions(target, "bot_a", true, () => `click${++operations}`);
    return <BotLocalTaskCards botName="Iris" tasks={tasks} />;
  }
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <Cards />
    </QueryClientProvider>,
  );
  return {
    sent,
    /** The stream is open and the read that it caused is on screen. */
    async settled() {
      await waitFor(() => expect(push).toBeDefined());
      await expect.poll(() => reads).toBeGreaterThan(1);
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    },
    /** Changes the Task on the computer, which tells the clients that already read it. */
    async change(next: Answer) {
      await this.settled();
      listed = next;
      act(() => push?.(event("bots_updated", 2)));
    },
    /** What the computer does with the next decision. */
    onDecision(next: Answer, then: Answer = next) {
      decided = next;
      listed = then;
    },
  };
}

test("a result appears when the Bot presents it, and Accept finishes the Task", async () => {
  const computer = showCards(working);
  await computer.change(task);

  const card = await screen.findByRole("region", { name: "Result r1: Fix the login page" });
  // The words of an agent are data: no Markdown.
  expect(card).toHaveTextContent("Fixed **it**");
  computer.onDecision({
    ...task,
    state: LocalTaskState.DONE,
    acceptedRevision: 1,
    revisions: [{ ...task.revisions[0], review: DeliveryReviewState.ACCEPTED }],
    openDecisions: [],
  });
  fireEvent.click(screen.getByRole("button", { name: "Accept r1" }));
  await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
  expect(computer.sent).toEqual([
    { method: "AcceptDelivery", taskId: "t1", revision: 1, operationId: "click1" },
  ]);
});

test("a result shows its changes, what the Bot found, and takes a request for changes", async () => {
  const evidence = {
    changes: {
      case: "captured",
      value: {
        files: [
          { path: "login.ts", kind: ChangedFileKind.MODIFIED, addedLines: 1, removedLines: 0 },
        ],
        totalFiles: 1,
        addedLines: 1,
        removedLines: 0,
        leftOut: [],
      },
    },
    checks: [
      {
        item: "Tests pass",
        finding: ChecklistFinding.MET,
        note: "",
        basis: {
          case: "command",
          value: { command: "npm test", ending: "exit code 0", output: "" },
        },
      },
      {
        item: "Safari works",
        finding: ChecklistFinding.NOT_VERIFIED,
        note: "Nobody tried it",
        basis: { case: undefined },
      },
    ],
  };
  const computer = showCards({ ...task, attempts: [{ ...attempt, evidence }] });
  const card = await screen.findByRole("region", { name: "Result r1: Fix the login page" });
  expect(card).toHaveTextContent("Met Tests passThe agent ran: npm test (exit code 0)");
  expect(card).toHaveTextContent("Not verified Safari worksNobody tried it");
  expect(card).toHaveTextContent("1 file changed, +1 -0");
  fireEvent.click(screen.getByText("login.ts, +1 -0"));
  expect(await screen.findByText("+fixed **login.ts**")).toBeVisible();

  const request = screen.getByRole("button", { name: "Request changes" });
  expect(request).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox", { name: "What should change?" }), {
    target: { value: " Add a test. " },
  });
  computer.onDecision(working);
  fireEvent.click(request);
  await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
  expect(computer.sent).toEqual([
    {
      method: "RequestDeliveryChanges",
      taskId: "t1",
      revision: 1,
      feedback: "Add a test.",
      operationId: "click1",
    },
  ]);
});

test("a result without a repository says so", async () => {
  const evidence = { changes: { case: "noRepository", value: true }, checks: [] };
  showCards({ ...task, attempts: [{ ...attempt, evidence }] });
  expect(await screen.findByText("No repository: changes not captured")).toBeVisible();
});

test("an Accept that fails shows what the Task is now", async () => {
  const computer = showCards(task);
  const accept = await screen.findByRole("button", { name: "Accept r1" });
  computer.onDecision(new DaemonRpcError(StatusCode.FAILED_PRECONDITION, "", "Task changed"), {
    ...task,
    revisions: [
      { ...task.revisions[0], review: DeliveryReviewState.SUPERSEDED },
      { number: 2, attemptId: "a1", review: DeliveryReviewState.OPEN, summary: "Again" },
    ],
    openDecisions: [{ decision: { case: "reviewRevision", value: 2 } }],
  });
  fireEvent.click(accept);
  expect(await screen.findByRole("button", { name: "Accept r2" })).toBeVisible();
  expect(computer.sent).toHaveLength(1);
});

test("a failed start says why and takes the owner's answer", async () => {
  const computer = showCards(failed);
  const card = await screen.findByRole("region", { name: "Not finished: Fix the login page" });
  expect(card).toHaveTextContent("Could not start codex");
  const send = screen.getByRole("button", { name: "Send" });
  expect(send).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox", { name: "What should Iris do?" }), {
    target: { value: " Use Claude Code. " },
  });
  computer.onDecision(working);
  fireEvent.click(send);
  await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
  expect(computer.sent).toEqual([
    {
      method: "AnswerTaskFailure",
      taskId: "t1",
      attemptId: "a1",
      text: "Use Claude Code.",
      operationId: "click1",
    },
  ]);
});

test("Tasks that cannot be read say so and can be read again", async () => {
  const computer = showCards(new DaemonRpcError(StatusCode.INTERNAL, "", "database"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not read the Tasks of Iris.");
  computer.onDecision(task);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("button", { name: "Accept r1" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a computer without Local Tasks shows nothing", async () => {
  const computer = showCards(new DaemonRpcError(StatusCode.UNIMPLEMENTED, "", "no such method"));
  await computer.settled();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("region")).toBeNull();
});

test("several questions of an agent are answered together", async () => {
  const computer = showCards(asking);
  await screen.findByRole("region", { name: "Question: Fix the login page" });
  const send = screen.getByRole("button", { name: "Send" });
  fireEvent.click(screen.getByRole("checkbox", { name: "S" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "M" }));
  expect(send).toBeDisabled();
  fireEvent.click(screen.getByRole("radio", { name: "Red" }));
  // Own words take the place of the option.
  fireEvent.change(screen.getByRole("textbox", { name: "Your own answer: Which color?" }), {
    target: { value: "Green" },
  });
  expect(screen.getByRole("radio", { name: "Red" })).not.toBeChecked();
  computer.onDecision(working);
  fireEvent.click(send);
  await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
  expect(computer.sent).toMatchObject([
    {
      method: "AnswerAgentRequest",
      requestId: "q1",
      answers: [{ options: [], text: "Green" }, { options: [0, 1] }],
      operationId: "click1",
    },
  ]);
});

test("what a Guardrail stopped is shown whole and allowed once", async () => {
  const computer = showCards({
    ...asking,
    openDecisions: [{ decision: { case: "guardrailRequestId", value: "q1" } }],
    agentRequests: [
      {
        ...question,
        kind: AgentRequestKind.PERMISSION,
        command: "git push origin main",
        guardrail: "Merge to main",
        canApprove: true,
      },
    ],
  });
  const card = await screen.findByRole("region", {
    name: "Needs your approval: Fix the login page",
  });
  expect(card).toHaveTextContent("git push origin main");
  expect(card).toHaveTextContent("Merge to main");
  computer.onDecision(working);
  fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
  await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
  expect(computer.sent).toMatchObject([
    { method: "DecideAgentGuardrail", requestId: "q1", approve: true },
  ]);
});

test("a request that Sigo cannot read leads to the terminal", async () => {
  showCards({
    ...asking,
    agentRequests: [{ ...question, kind: AgentRequestKind.SCREEN, questions: [], about: "Hm" }],
  });
  const card = await screen.findByRole("region", { name: "Question: Fix the login page" });
  expect(card).toHaveTextContent("Answer it in the terminal of the agent.");
  expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
});

test("an answer of the Bot is listed and corrected", async () => {
  const answered = {
    ...question,
    state: AgentRequestState.ANSWERED,
    answeredByBot: true,
    answer: "Red",
  };
  const computer = showCards({ ...working, agentRequests: [answered] });
  const list = await screen.findByRole("region", { name: "Answered by Iris" });
  expect(list).toHaveTextContent("Iris: Red");
  fireEvent.click(screen.getByRole("button", { name: "Correct" }));
  fireEvent.change(screen.getByRole("textbox", { name: "What should the agent do instead?" }), {
    target: { value: "Use blue." },
  });
  computer.onDecision({
    ...working,
    agentRequests: [
      {
        ...answered,
        state: AgentRequestState.CORRECTED,
        correction: "Use blue.",
        correctionWaiting: true,
      },
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(list).toHaveTextContent("You corrected it: Use blue."));
  expect(list).toHaveTextContent("the agent does not have it yet");
  expect(computer.sent).toMatchObject([
    { method: "CorrectAgentAnswer", requestId: "q1", text: "Use blue." },
  ]);
});

test("a Task says when its agent waits for a place or for its limit", async () => {
  const [first] = working.attempts;
  const computer = showCards({
    ...working,
    attempts: [{ ...first, state: TaskAttemptState.QUEUED, startedAt: undefined }],
  });
  expect(await screen.findByRole("listitem")).toHaveTextContent(
    "Fix the login pageQueued \u00b7 Starts when another agent is finished",
  );
  await computer.change({
    ...working,
    attempts: [
      {
        ...first,
        state: TaskAttemptState.WAITING_FOR_LIMIT,
        limitResetsAt: new Date(2026, 0, 5, 15, 40).getTime(),
      },
    ],
  });
  await waitFor(() =>
    expect(screen.getByRole("listitem")).toHaveTextContent(
      /Waiting for agent limit \u00b7 Goes on at .*40/,
    ),
  );
  await computer.change(working);
  await waitFor(() => expect(screen.queryByRole("listitem")).toBeNull());
});
