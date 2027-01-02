import { createOutgoingMessages } from "@sigo/bots/client";
import { BOT_CONVERSATION_PROTOCOL_VERSION } from "@sigo/bots/contract";
import {
  useBotConversationSubscription,
  useLocalTaskCards,
  waitingAsks,
  type LocalTaskCard,
} from "@sigo/bots/headless";
import {
  AgentRequestKind,
  AgentRequestState,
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
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { expect, onTestFinished, test, vi } from "vitest";

import { giveTextRoom, scrollTextTo } from "../../ui/testing/text-room.ts";
import { BotChatComposer } from "./bot-chat-composer.tsx";
import { BotLocalTaskCards } from "./bot-local-task-cards.tsx";
import { LocalTaskView } from "./local-task-view.tsx";
import { fieldWith, quietBottom } from "./testing/chat-bottom.ts";
import { idleLivePreview } from "./testing/home-tasks.ts";
import { iris } from "./testing/iris.ts";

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

const question = {
  id: "q1",
  attemptId: "a1",
  kind: AgentRequestKind.QUESTION,
  state: AgentRequestState.WAITS_FOR_OWNER,
  askedAt: 1000,
  questions: [
    { text: "Which color?", options: [{ label: "Red" }, { label: "Blue" }], ownWords: true },
    { text: "Which sizes?", several: true, options: [{ label: "S" }, { label: "M" }] },
  ],
};
const asking = {
  ...working,
  state: LocalTaskState.NEEDS_YOU,
  openDecisions: [{ decision: { case: "questionRequestId", value: "q1" } }],
  agentRequests: [question],
};
const stopped = {
  ...asking,
  openDecisions: [{ decision: { case: "guardrailRequestId", value: "q1" } }],
  agentRequests: [
    {
      ...question,
      kind: AgentRequestKind.PERMISSION,
      questions: [{ text: "Allow this command?", options: [{ label: "Yes, always" }] }],
      command: "git push origin main",
      guardrail: "Merge to main",
      canApprove: true,
    },
  ],
};

const ANSWERS = new Set([
  "AnswerAgentRequest",
  "DecideAgentGuardrail",
  "CorrectAgentAnswer",
  "AcceptDelivery",
  "RequestDeliveryChanges",
  "AnswerTaskFailure",
  "CancelLocalTask",
  "OpenFollowUpTask",
  "DiscardKeptWorktree",
]);

type Answer = object | Error;

/**
 * The conversation of one Bot on a computer that holds `first` and tells of every change: results in the text, and what
 * is asked at the bottom with the message field.
 */
function showCards(first: Answer, { onTask = false }: { readonly onTask?: boolean } = {}) {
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
  const outgoing = createOutgoingMessages();
  const rpc = createFakeRpcClient(
    ({ method, input }) => {
      if (method === "ListLocalTasks") {
        reads += 1;
        return { tasks: [answer(listed)] };
      }
      if (method === "ReadDeliveryChange") {
        const { path } = input as { path: string };
        const value =
          path === "long.ts"
            ? `@@ -1,4099 +1,4100 @@\n${" same\n".repeat(4099)}+last\n`
            : `@@ -0,0 +1 @@\n+fixed **${path}**\n`;
        return { result: { case: "patch", value } };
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
    outgoing: () => outgoing,
    snapshots: {
      readBots: () => Promise.reject(new Error("offline")),
      readConversation: () => Promise.reject(new Error("offline")),
    },
  } as unknown as Parameters<typeof useLocalTaskCards>[0];
  let operations = 0;
  const opened: unknown[] = [];
  /** What went to the Bot as an ordinary message. */
  const said: string[] = [];
  function Cards({ offline }: { readonly offline: boolean }) {
    const { conversation } = useBotConversationSubscription(target, "bot_a", {});
    const tasks = useLocalTaskCards(
      target,
      "bot_a",
      { live: !offline, offline, computer: { kind: "own", name: "Studio" }, now: Date.now() },
      () => `click${++operations}`,
    );
    const [draft, setDraft] = useState("");
    const [changesTo, setChangesTo] = useState<LocalTaskCard>();
    return (
      <>
        <BotLocalTaskCards
          botName="Iris"
          rows={[]}
          tasks={{ ...tasks, target }}
          onOpenTask={(taskId) => opened.push(taskId)}
          onRequestChanges={setChangesTo}
          onOpenPreview={(preview) => opened.push(preview)}
          onOpenOutside={(id) => opened.push(id)}
        />
        {onTask && tasks.tasks?.[0] && (
          <LocalTaskView
            target={target}
            bot={iris}
            task={tasks.tasks[0]}
            conversation={conversation}
            answers={tasks.cards}
            onCorrect={tasks.answer}
            computerName="Studio"
            offline={offline}
            waitsFor={{ kind: "computer" }}
            livePreview={idleLivePreview}
            onBack={vi.fn()}
            onTell={vi.fn()}
            onShowInChat={vi.fn()}
            onOpenWork={() => undefined}
            onOpenTerminal={vi.fn()}
            onOpenChanges={vi.fn()}
          />
        )}
        <BotChatComposer
          {...quietBottom}
          asks={waitingAsks([], tasks.cards, { answering: false })}
          tasks={{ ...tasks, hasTerminal: ({ terminalId }) => terminalId !== "gone" }}
          canReadLive={!offline}
          block={offline ? "offline" : undefined}
          waiting={fieldWith(draft, { onDraftChange: setDraft })}
          changesTo={changesTo}
          onChangesTo={setChangesTo}
          onSend={({ text }) => {
            said.push(text);
            return Promise.resolve("sent");
          }}
          onOpenTerminal={(terminal) => opened.push(terminal)}
        />
      </>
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
    said,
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

const review = () => screen.findByRole("region", { name: "Review: Fix the login page" });
const asked = (text: string) => screen.findByRole("region", { name: `Question: ${text}` });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const field = () => screen.getByRole("textbox", { name: "Message Iris" });
const write = (value: string) => fireEvent.change(field(), { target: { value } });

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
  await screen.findByRole("button", { name: "Fix the login pageAccepted" });
  expect(screen.queryByRole("region")).toBeNull();
  expect(computer.sent).toEqual([
    { method: "AcceptDelivery", taskId: "t1", revision: 1, operationId: "click1" },
  ]);
});

test("an answer on another device settles the card here", async () => {
  const computer = showCards(task);
  await review();
  await computer.change(accepted);
  await screen.findByRole("button", { name: "Fix the login pageAccepted on another device" });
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

test("the whole of a long command waits behind a button", async () => {
  const value = { command: "cat > a.py <<'E'\nsecret line\nE", ending: "exit code 0", output: "" };
  const checks = [
    {
      item: "Tests pass",
      finding: ChecklistFinding.MET,
      note: "",
      basis: { case: "command" as const, value },
    },
  ];
  showCards({ ...task, attempts: [{ ...attempt, evidence: { changes: captured, checks } }] });
  const card = await review();
  // What proves it is one press away.
  press(/Tests pass/u);
  expect(card).not.toHaveTextContent("secret line");
  press("Show the whole command");
  expect(card).toHaveTextContent("secret line");
  press("Hide the command");
  expect(card).not.toHaveTextContent("secret line");
});

test("a result shows its changes and what the Bot found, and the message field takes what should change", async () => {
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
  expect(card).toHaveTextContent("Safari worksNobody tried it");
  expect(card).toHaveTextContent("1 of 2 checked");
  press(/^View all changes/u);
  // Its lines are drawn only near the view, which has no size here; the browser test reads them.
  const file = await screen.findByRole("region", { name: "login.ts" });
  await waitFor(() => expect(file).not.toHaveTextContent("not shown yet"));
  press("Close");

  press("Request changes\u2026");
  expect(field()).toHaveAttribute("placeholder", "What should change?");
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  write("Add a test.");
  // The words come back when they did not arrive, still meant for this result.
  computer.onDecision(new Error("connection lost"), {
    ...task,
    attempts: [{ ...attempt, evidence }],
  });
  press("Send");
  expect(field()).toHaveValue("");
  await waitFor(() => expect(field()).toHaveValue("Add a test."));
  expect(field()).toHaveAttribute("placeholder", "What should change?");
  computer.onDecision(working);
  press("Send");
  await waitFor(() => expect(computer.sent).toHaveLength(2));
  const change = {
    method: "RequestDeliveryChanges",
    taskId: "t1",
    revision: 1,
    feedback: "Add a test.",
    operationId: "click1",
  };
  expect(computer.sent).toEqual([change, change]);
  expect(computer.said).toEqual([]);
});

test("a long diff says how many lines are missing and shows them on a press", async () => {
  const long = { path: "long.ts", previousPath: "old.ts", kind: ChangedFileKind.RENAMED };
  const files = [{ ...long, addedLines: 1, removedLines: 0 }];
  const evidence = { changes: { ...captured, value: { ...captured.value, files } }, checks: [] };
  showCards({ ...task, attempts: [{ ...attempt, evidence }] });
  await review();
  press(/^View all changes/u);
  const file = await screen.findByRole("region", { name: "long.ts" });
  await waitFor(() => expect(file).toHaveTextContent("100 more lines"));
  expect(file).toHaveTextContent("Renamed from old.ts");
  press("Show it");
  expect(file).not.toHaveTextContent("more lines");
});

test("a newer result closes an open one, and leads to itself", async () => {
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
  await screen.findByText("There is a newer result");
  const [older, newer] = screen.getAllByRole("region", { name: "Review: Fix the login page" });
  expect(older).toHaveTextContent("There is a newer result");
  expect(screen.getAllByRole("button", { name: "Accept" })).toHaveLength(1);
  press("Show it");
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
  await screen.findByRole("button", { name: /Accepted$/u });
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
  expect(card).toHaveTextContent("Nothing was changed.");
  // The terminal of the agent is gone, so there is nothing to open.
  expect(screen.queryByRole("button", { name: "Open terminal" })).toBeNull();
  expect(field()).toHaveAttribute("placeholder", "Or say what to try next");
  write("Use Claude Code.");
  computer.onDecision(new Error("connection lost"), failed);
  press("Send");
  await screen.findByText("Not sent. Studio did not reply.");
  await waitFor(() => expect(field()).toHaveValue("Use Claude Code."));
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
  const card = await screen.findByRole("region", { name: "Changed after you accepted" });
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

test("changes that came after the press are not discarded, and the new card says so", async () => {
  const kept = { attemptId: "a1", directory: "/tmp/w", reason: "", changes: captured.value };
  const seen = { ...accepted, keptWorktrees: [{ ...kept, discardToken: "seen" }] };
  const newer = { ...accepted, keptWorktrees: [{ ...kept, discardToken: "newer" }] };
  const computer = showCards(seen);
  await screen.findByRole("region", { name: "Changed after you accepted" });
  press("Discard changes\u2026");
  computer.onDecision(
    new DaemonRpcError(StatusCode.FAILED_PRECONDITION, DOMAIN_CODES.VERSION_CONFLICT, ""),
    newer,
  );
  press("Discard changes");
  await screen.findByRole("button", { name: "Discard changes\u2026" });
  expect(
    screen.getByText("Not sent. Something changed meanwhile. Look at it again."),
  ).toBeVisible();
  expect(computer.sent).toMatchObject([{ discardToken: "seen" }]);
});

test("an accepted result on no branch says in which folder it is, also after a reload", async () => {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  onTestFinished(() => void Reflect.deleteProperty(navigator, "clipboard"));
  showCards({ ...accepted, resultDirectory: "/Users/ada/.sigo-host/worktrees/login" });
  expect(await screen.findByRole("button", { name: /Accepted/u })).toBeVisible();
  expect(screen.getByText("The result is in /Users/ada/.sigo-host/worktrees/login")).toBeVisible();
  // It is no leftover: nothing is to be decided.
  expect(screen.queryByRole("region")).toBeNull();
  press("Copy path");
  await screen.findByRole("button", { name: "Copied" });
  expect(writeText).toHaveBeenCalledWith("/Users/ada/.sigo-host/worktrees/login");
});

test("an accepted result says on which branch it is, also after a reload", async () => {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  onTestFinished(() => void Reflect.deleteProperty(navigator, "clipboard"));
  showCards({ ...accepted, branch: { case: "resultBranch", value: "sigo/fix-login" } });
  expect(await screen.findByText("The result is on branch sigo/fix-login")).toBeVisible();
  press("Copy name");
  await screen.findByRole("button", { name: "Copied" });
  expect(writeText).toHaveBeenCalledWith("sigo/fix-login");
});

test("a result that got no branch says why", async () => {
  const problem = "Sigo could not put the result on a branch. It is locked.";
  const resultDirectory = "/Users/ada/.sigo-host/worktrees/login";
  const branch = { case: "resultBranchProblem", value: problem } as const;
  showCards({ ...accepted, resultDirectory, branch });
  const both = `The result is in ${resultDirectory}. ${problem}`;
  expect(await screen.findByText(both)).toBeVisible();
  cleanup();
  showCards({ ...accepted, branch });
  expect(await screen.findByText(problem)).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Copy/u })).toBeNull();
});

test("the changes of work in a Lent terminal may be the owner's own", async () => {
  const evidence = { changes: captured, checks: [] };
  const lentTerminal = { coreId: "core", terminalId: "term" };
  showCards({ ...task, attempts: [{ ...attempt, evidence, lentTerminal }] });
  expect(await review()).toHaveTextContent("Your own edits since then may be among them.");
});

test("Tasks that cannot be read say so and can be read again", async () => {
  const computer = showCards(new DaemonRpcError(StatusCode.UNIMPLEMENTED, "", "no such method"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not read the Tasks of Iris.");
  computer.onDecision(task);
  press("Try again");
  expect(await screen.findByRole("button", { name: "Accept" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("several questions of an agent are asked one by one and answered together", async () => {
  const computer = showCards(asking);
  expect(await asked("Which color?")).toHaveTextContent("Question 1 of 2");
  press("Red");
  await asked("Which sizes?");
  press("Question 2 of 2. Back to question 1");
  expect(field()).toHaveAttribute("placeholder", "Or answer in your own words");
  write("Green");
  press("Send");
  await asked("Which sizes?");
  // It takes no words, so the field writes to Iris and the card itself sends what is marked.
  expect(field()).toHaveAttribute("placeholder", "Message Iris");
  const card = await asked("Which sizes?");
  expect(within(card).getByRole("button", { name: "Send" })).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: "M" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "S" }));
  expect(computer.sent).toEqual([]);
  computer.onDecision(working);
  press("Send 2");
  const line = await screen.findByRole("button", { name: /Green, S, M/u });
  expect(line).not.toHaveTextContent("elsewhere");
  expect(computer.said).toEqual([]);
  expect(computer.sent).toMatchObject([
    {
      method: "AnswerAgentRequest",
      requestId: "q1",
      answers: [{ options: [], text: "Green" }, { options: [0, 1] }],
      operationId: "click1",
    },
  ]);
});

test("own words come back to the field when they were not carried out", async () => {
  const [first] = question.questions;
  const words = { ...asking, agentRequests: [{ ...question, questions: [first] }] };
  const computer = showCards(words);
  await asked("Which color?");
  computer.onDecision(new Error("connection lost"), words);
  write("Teal");
  press("Send");
  await screen.findByText("Not sent. Studio did not reply.");
  await waitFor(() => expect(field()).toHaveValue("Teal"));
});

test("a question that is gone without an answer here takes no more answers", async () => {
  const computer = showCards(asking);
  await asked("Which color?");
  await computer.change(working);
  expect(await screen.findByRole("button", { name: /No longer needed/u })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Red" })).toBeNull();
});

test("what a Guardrail stopped is shown word for word, and allowed for this one time", async () => {
  giveTextRoom({ shown: 100, whole: 100 });
  const computer = showCards(stopped);
  const card = await screen.findByRole("region", { name: "Guardrail: Run this command?" });
  expect(card).toHaveTextContent("git push origin main");
  expect(card).toHaveTextContent("Merge to main: this always comes to you.");
  // The option of the agent would allow more than this one time.
  expect(screen.queryByRole("button", { name: "Yes, always" })).toBeNull();
  computer.onDecision(working);
  press("Approve");
  await screen.findByRole("button", { name: /Approved/u });
  expect(computer.sent).toMatchObject([
    { method: "DecideAgentGuardrail", requestId: "q1", approve: true },
  ]);
});

test("a long action is approved only after its end was on the screen", async () => {
  giveTextRoom({ shown: 200, whole: 4000 });
  const command = `psql <<'SQL'\n${"UPDATE orders SET region = 'eu';\n".repeat(200)}DROP TABLE orders;`;
  const computer = showCards({
    ...stopped,
    agentRequests: [{ ...stopped.agentRequests[0], command }],
  });
  const card = await screen.findByRole("region", { name: "Guardrail: Run this command?" });
  expect(card).toHaveTextContent("DROP TABLE orders;");
  expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  fireEvent.keyDown(card, { key: "Enter", metaKey: true });
  scrollTextTo(3800);
  expect(computer.sent).toEqual([]);
  expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
});

test.each([
  ["that Sigo cannot read", { kind: AgentRequestKind.SCREEN, questions: [], about: "Hm" }],
  ["of which something is left out", { cut: true }],
])("a request %s leads to the terminal", async (_, change) => {
  const terminal = { coreId: "core", terminalId: "term", inUse: true };
  const computer = showCards({
    ...asking,
    attempts: [{ ...working.attempts[0], botTerminal: terminal }],
    agentRequests: [{ ...question, ...change }],
  });
  const card = await asked("Answer the agent in its terminal");
  expect(card).toHaveTextContent("Sigo cannot show all of this request");
  expect(screen.queryByRole("button", { name: "Red" })).toBeNull();
  press("Open terminal");
  expect(computer.opened).toMatchObject([{ coreId: "core", terminalId: "term" }]);
});

test("the card of an agent that is not signed in says so instead of showing its screen", async () => {
  const shown = { kind: AgentRequestKind.SCREEN, questions: [], about: "Not logged in" };
  showCards({
    ...asking,
    agentRequests: [{ ...question, ...shown, agentNotSignedIn: true }],
  });
  const card = await asked("The agent is not signed in");
  expect(card).toHaveTextContent("Open its terminal and sign in there. Then tell it to go on.");
  expect(card).not.toHaveTextContent("Not logged in");
});

test("the conversation says nothing of what the Bot answered", async () => {
  const answered = {
    ...question,
    state: AgentRequestState.ANSWERED,
    answeredByBot: true,
    answeredAt: Date.now(),
    answer: "Red",
  };
  const computer = showCards({ ...working, agentRequests: [answered] });
  await computer.settled();
  expect(screen.queryByText(/Iris answered/u)).toBeNull();
});

test("a request that the Bot passed on says why", async () => {
  const reason = "The Task does not say which color.";
  showCards({ ...asking, agentRequests: [{ ...question, reason }] });
  expect(await asked("Which color?")).toHaveTextContent(reason);
});

test("a request to a computer that is offline waits", async () => {
  const computer = showCards(asking);
  await asked("Which color?");
  computer.goOffline();
  expect(await asked("Which color?")).toHaveTextContent("Computer offline");
  expect(screen.getByRole("button", { name: "Red" })).toBeDisabled();
});

test("the answers of the Bot are on the page of the Task, and each can be corrected", async () => {
  const answered = (id: string, answer: string) => ({
    ...question,
    id,
    state: AgentRequestState.ANSWERED,
    answeredByBot: true,
    answeredAt: Date.now(),
    answer,
    reason: `The Task says ${id}.`,
  });
  const requests = [answered("q1", "Red"), answered("q2", "Large")];
  const computer = showCards({ ...working, agentRequests: requests }, { onTask: true });
  expect(await screen.findByText("Iris answered 2 requests")).toBeVisible();
  const list = await screen.findByRole("region", { name: "Answers of Iris" });
  expect(list).toHaveTextContent("Iris answered: Large");
  expect(list).toHaveTextContent("The Task says q2.");
  expect(list).not.toHaveTextContent("Red");
  press("1 earlier answer");
  expect(list).toHaveTextContent("Iris answered: Red");

  fireEvent.click(screen.getAllByRole("button", { name: /^Correct the answer/u })[0]!);
  fireEvent.change(screen.getByRole("textbox", { name: "What should the agent do instead?" }), {
    target: { value: "Use blue." },
  });
  const corrected = {
    ...requests[0],
    state: AgentRequestState.CORRECTED,
    correction: "Use blue.",
    correctionWaiting: true,
  };
  computer.onDecision({ ...working, agentRequests: [corrected, requests[1]] });
  fireEvent.click(within(list).getByRole("button", { name: "Send" }));
  await waitFor(() => expect(list).toHaveTextContent("You corrected Iris"));
  expect(list).toHaveTextContent("The agent does not have it yet");
  expect(list).toHaveTextContent("Use blue.");
  expect(computer.sent).toMatchObject([
    { method: "CorrectAgentAnswer", requestId: "q1", text: "Use blue." },
  ]);
});
