import { BOT_CONVERSATION_PROTOCOL_VERSION } from "@sigo/bots/contract";
import { useBotConversationSubscription, useLocalTaskCards } from "@sigo/bots/headless";
import {
  ChangedFileKind,
  ChecklistFinding,
  DaemonRpcError,
  DOMAIN_CODES,
  DeliveryReviewState,
  LocalTaskState,
  StatusCode,
  TaskAttemptFailure,
  TaskAttemptOrigin,
  TaskAttemptState,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";

import { BotLocalTaskCards } from "./bot-local-task-cards.tsx";

const attempt = {
  id: "a1",
  state: TaskAttemptState.DELIVERED,
  origin: TaskAttemptOrigin.DISPATCHED,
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
    {
      number: 1,
      attemptId: "a1",
      review: DeliveryReviewState.OPEN,
      summary: "Fixed **it**",
      presentedAt: 3000,
    },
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
  attempts: [
    {
      ...attempt,
      state: TaskAttemptState.LOST,
      failure: TaskAttemptFailure.NOT_STARTED,
      endingNote: "Could not start codex",
      botTerminal: { coreId: "core", terminalId: "gone", inUse: false },
    },
  ],
  openDecisions: [{ decision: { case: "failedAttemptId", value: "a1" } }],
};

const ANSWERS = new Set([
  "AcceptDelivery",
  "RequestDeliveryChanges",
  "AnswerTaskFailure",
  "CancelLocalTask",
  "OpenFollowUpTask",
  "DiscardKeptWorktree",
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
          result: {
            case: "patch",
            value: `@@ -0,0 +1 @@\n+fixed **${(input as { path: string }).path}**\n`,
          },
        };
      }
      if (ANSWERS.has(method)) {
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
  } as unknown as Parameters<typeof useLocalTaskCards>[0];
  let operations = 0;
  const opened: unknown[] = [];
  function Cards({ offline }: { readonly offline: boolean }) {
    useBotConversationSubscription(target, "bot_a", {});
    const tasks = useLocalTaskCards(
      target,
      "bot_a",
      { live: !offline, offline, computer: { kind: "own", name: "Studio" }, now: Date.now() },
      () => `click${++operations}`,
    );
    return (
      <BotLocalTaskCards
        botName="Iris"
        tasks={{ ...tasks, target, hasTerminal: ({ terminalId }) => terminalId !== "gone" }}
        onOpenTerminal={(terminal) => opened.push(terminal)}
      />
    );
  }
  const queries = createTestQueryClient();
  const page = (offline: boolean) => (
    <QueryClientProvider client={queries}>
      <Cards offline={offline} />
    </QueryClientProvider>
  );
  const { rerender } = render(page(false));
  return {
    sent,
    opened,
    goOffline: () => rerender(page(true)),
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

const review = (name = "Review r1: Fix the login page") => screen.findByRole("region", { name });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const write = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });

const accepted = {
  ...task,
  state: LocalTaskState.DONE,
  acceptedRevision: 1,
  revisions: [
    {
      ...task.revisions[0],
      review: DeliveryReviewState.ACCEPTED,
      answer: { answeredAt: Date.now() },
    },
  ],
  openDecisions: [],
};

test("a result appears when the Bot presents it, and Accept finishes the Task", async () => {
  const computer = showCards(working);
  await computer.change(task);

  // The words of an agent are data: no Markdown.
  expect(await review()).toHaveTextContent("Fixed **it**");
  computer.onDecision(accepted);
  press("Accept");
  const line = await screen.findByRole("button", { name: /^Accepted r1/u });
  expect(line).not.toHaveTextContent("elsewhere");
  expect(screen.queryByRole("region")).toBeNull();
  expect(computer.sent).toEqual([
    { method: "AcceptDelivery", taskId: "t1", revision: 1, operationId: "click1" },
  ]);
});

test("an answer on another device settles the card here", async () => {
  const computer = showCards(task);
  await review();
  await computer.change(accepted);
  expect(await screen.findByRole("button", { name: /^Accepted r1/u })).toHaveTextContent(
    "Answered elsewhere",
  );
  expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
});

const captured = {
  case: "captured",
  value: {
    files: [{ path: "login.ts", kind: ChangedFileKind.MODIFIED, addedLines: 1, removedLines: 0 }],
    totalFiles: 1,
    addedLines: 1,
    removedLines: 0,
    leftOut: [],
  },
};

test("a result shows its changes, what the Bot found, and takes a request for changes", async () => {
  const evidence = {
    changes: captured,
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
  const card = await review();
  expect(card).toHaveTextContent("Tests passnpm test: exit code 0Met");
  expect(card).toHaveTextContent("Safari worksNobody tried itNot verified");
  expect(card).toHaveTextContent("1 of 2 not verified");
  press(/^View all changes/u);
  // Its lines are drawn only near the view, which has no size here; the browser test reads them.
  const file = await screen.findByRole("region", { name: "login.ts" });
  await waitFor(() => expect(file).not.toHaveTextContent("not shown yet"));
  press("Close");

  press("Request changes\u2026");
  expect(screen.getByRole("button", { name: "Request changes" })).toBeDisabled();
  write("What should change?", " Add a test. ");
  computer.onDecision(working);
  press("Request changes");
  await waitFor(() => expect(computer.sent).toHaveLength(1));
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

test("a newer result turns an open one gray, and leads to itself", async () => {
  const computer = showCards(task);
  await review();
  await computer.change({
    ...task,
    attempts: [attempt, { ...attempt, id: "a2", origin: TaskAttemptOrigin.CHANGES_REQUESTED }],
    revisions: [
      { ...task.revisions[0], review: DeliveryReviewState.SUPERSEDED, supersededBy: 2 },
      { ...task.revisions[0], number: 2, attemptId: "a2" },
    ],
    openDecisions: [{ decision: { case: "reviewRevision", value: 2 } }],
  });
  const newer = await review("Review r2: Fix the login page");
  expect(await review()).toHaveTextContent("Superseded by r2");
  expect(screen.getAllByRole("button", { name: "Accept" })).toHaveLength(1);
  press("Show r2");
  expect(newer).toHaveFocus();
});

test("an Accept without a reply says so, and the next press is the same answer", async () => {
  const computer = showCards(task);
  await review();
  computer.onDecision(new Error("connection lost"), task);
  press("Accept");
  expect(await screen.findByText("Not sent. Studio did not reply.")).toBeVisible();
  computer.onDecision(accepted);
  press("Accept");
  await screen.findByRole("button", { name: /^Accepted r1/u });
  expect(computer.sent).toHaveLength(2);
  expect(computer.sent[1]).toEqual(computer.sent[0]);
});

test("an offline computer keeps what was read and takes no answer", async () => {
  const computer = showCards(task);
  await review();
  computer.goOffline();
  expect(await review()).toHaveTextContent("Computer offline");
  expect(screen.getByRole("button", { name: "Accept" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Request changes\u2026" })).toBeDisabled();
});

test("a failed start says why, and can be started again or answered in words", async () => {
  const computer = showCards(failed);
  const card = await screen.findByRole("region", { name: /^Question, failed: The agent could/u });
  expect(card).toHaveTextContent("Could not start codex");
  // The terminal of the agent is gone, so there is nothing to open.
  expect(screen.queryByRole("button", { name: "Open terminal" })).toBeNull();
  press("Tell Iris what to do\u2026");
  write("What should Iris do?", " Use Claude Code. ");
  computer.onDecision(new Error("connection lost"), failed);
  press("Send");
  await screen.findByText("Not sent. Studio did not reply.");
  press("Cancel");
  computer.onDecision(working);
  press("Try again");
  await screen.findByRole("button", { name: /^Started again/u });
  const answer = { method: "AnswerTaskFailure", taskId: "t1", attemptId: "a1" };
  expect(computer.sent).toEqual([
    { ...answer, text: "Use Claude Code.", operationId: "click1" },
    { ...answer, restart: true, operationId: "click2" },
  ]);
});

test("what is left after Accept goes on as a Task or is discarded", async () => {
  const kept = {
    attemptId: "a1",
    directory: "/tmp/w",
    reason: "Something changed after it.",
    changes: captured.value,
    discardToken: "seen",
  };
  const computer = showCards({ ...accepted, keptWorktrees: [kept] });
  const card = await screen.findByRole("region", { name: "Changes after r1" });
  expect(card).toHaveTextContent("login.ts");
  computer.onDecision(new Error("connection lost"), { ...accepted, keptWorktrees: [kept] });
  press("Open follow-up Task");
  await screen.findByText("Not sent. Studio did not reply.");
  press("Discard changes\u2026");
  const refused = "It holds the accepted result, which is on no branch.";
  computer.onDecision(
    new DaemonRpcError(StatusCode.FAILED_PRECONDITION, DOMAIN_CODES.INVALID_REQUEST, refused),
    { ...accepted, keptWorktrees: [kept] },
  );
  press("Discard changes");
  await screen.findByText(`Not sent. ${refused}`);
  computer.onDecision(accepted);
  press("Discard changes");
  await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
  expect(computer.sent).toMatchObject([
    { method: "OpenFollowUpTask", attemptId: "a1", title: "Follow-up: Fix the login page" },
    { method: "DiscardKeptWorktree" },
    { method: "DiscardKeptWorktree", taskId: "t1", attemptId: "a1", discardToken: "seen" },
  ]);
});

test("an accepted result on no branch says in which folder it is, also after a reload", async () => {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  onTestFinished(() => void Reflect.deleteProperty(navigator, "clipboard"));
  showCards({ ...accepted, resultDirectory: "/Users/ada/.sigo-host/worktrees/login" });
  expect(await screen.findByRole("button", { name: /^Accepted r1/u })).toBeVisible();
  expect(screen.getByText("The result is in /Users/ada/.sigo-host/worktrees/login")).toBeVisible();
  // It is no leftover: nothing is to be decided.
  expect(screen.queryByRole("region")).toBeNull();
  press("Copy path");
  await screen.findByRole("button", { name: "Copied" });
  expect(writeText).toHaveBeenCalledWith("/Users/ada/.sigo-host/worktrees/login");
});

test("the terminal of the work can be opened while it exists", async () => {
  const lentTerminal = { coreId: "core", terminalId: "term" };
  const computer = showCards({ ...task, attempts: [{ ...attempt, lentTerminal }] });
  await review();
  press("Open terminal");
  expect(computer.opened).toEqual([lentTerminal]);
});

test("Tasks that cannot be read say so and can be read again", async () => {
  const computer = showCards(new DaemonRpcError(StatusCode.INTERNAL, "", "database"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not read the Tasks of Iris.");
  computer.onDecision(task);
  press("Try again");
  expect(await screen.findByRole("button", { name: "Accept" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a computer without Local Tasks shows nothing", async () => {
  const computer = showCards(new DaemonRpcError(StatusCode.UNIMPLEMENTED, "", "no such method"));
  await computer.settled();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("region")).toBeNull();
});
