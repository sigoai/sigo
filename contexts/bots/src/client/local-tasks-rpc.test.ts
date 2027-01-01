import {
  TasksService,
  ChangedFileKind,
  ChecklistFinding,
  DeliveryReviewState,
  LeftOutReason,
  LocalTaskState,
  NoPatchReason,
  TaskAttemptFailure,
  MessageWaitReason,
  TaskAttemptOrigin,
  TaskAttemptState,
} from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { describe, expect, it } from "vitest";

import {
  acceptDelivery,
  answerAgentRequest,
  answerTaskFailure,
  cancelLocalTask,
  discardKeptWorktree,
  correctAgentAnswer,
  decideAgentGuardrail,
  editLocalTask,
  listLocalTasks,
  openFollowUpTask,
  readDeliveryChange,
  requestDeliveryChanges,
} from "../client.ts";

const waiting = {
  id: "t1",
  botId: "bot_a",
  title: "Fix the login page",
  description: "- [ ] Safari works",
  checklist: ["Safari works"],
  requirementsVersion: 1,
  state: LocalTaskState.NEEDS_YOU,
  attempts: [
    {
      id: "a1",
      state: TaskAttemptState.DELIVERED,
      origin: TaskAttemptOrigin.LENT,
      lentTerminal: { coreId: "core", terminalId: "term" },
      requirementsVersion: 1,
      createdAt: 1000,
      startedAt: 2000,
      endedAt: 3000,
    },
  ],
  revisions: [
    {
      number: 1,
      attemptId: "a1",
      review: DeliveryReviewState.OPEN,
      summary: "Fixed it",
      presentedAt: 3000,
    },
  ],
  openDecisions: [{ decision: { case: "reviewRevision" as const, value: 1 } }],
};

describe("Local Tasks client", () => {
  it("lists a Task with its work and what waits for the owner", async () => {
    const asked: string[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.listLocalTasks, async ({ botId }) => {
        asked.push(botId);
        return { tasks: [waiting] };
      });
    });
    expect((await listLocalTasks(rpc, "bot_a")).tasks).toEqual([
      {
        id: "t1",
        botId: "bot_a",
        title: "Fix the login page",
        description: "- [ ] Safari works",
        checklist: ["Safari works"],
        requirementsVersion: 1,
        state: "needs_you",
        attempts: [
          {
            id: "a1",
            state: "delivered",
            origin: "lent",
            lentTerminal: { coreId: "core", terminalId: "term" },
            requirementsVersion: 1,
            createdAt: 1000,
            startedAt: 2000,
            endedAt: 3000,
          },
        ],
        revisions: [
          { number: 1, attemptId: "a1", review: "open", summary: "Fixed it", presentedAt: 3000 },
        ],
        openDecisions: [{ kind: "review", revision: 1 }],
        keptWorktrees: [],
        agentRequests: [],
      },
    ]);
    expect(asked).toEqual(["bot_a"]);
  });

  it("reads what the agents of a Task are handed, and refuses one without its record", async () => {
    const record = {
      id: "att_1",
      name: "receipts.csv",
      mediaType: "text/csv",
      size: 12,
      kind: { case: "file" as const, value: {} },
      quoted: false,
    };
    const awaited = { environmentId: "env_old", computerName: "MacBook Pro" };
    let attachments: object[] = [
      {
        conversationId: "conv_1",
        attachment: { ...record, bytes: { case: "awaited" as const, value: awaited } },
      },
    ];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.listLocalTasks, async () => ({
        tasks: [{ ...waiting, attachments }],
      }));
    });
    expect((await listLocalTasks(rpc, "bot_a")).tasks[0]?.attachments).toEqual([
      {
        conversationId: "conv_1",
        attachment: { ...record, kind: { type: "file" }, bytes: { state: "awaited", ...awaited } },
      },
    ]);
    attachments = [{ conversationId: "conv_1" }];
    await expect(listLocalTasks(rpc, "bot_a")).rejects.toMatchObject({
      kind: "invalid_response",
    });
  });

  it("sends each decision with what the person saw and the ID of the click", async () => {
    const sent: unknown[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.editLocalTask, async (request) => {
        sent.push([request.taskId, request.requirementsVersion, request.title]);
        return { task: waiting };
      });
      server.handleUnary(TasksService.method.acceptDelivery, async (request) => {
        sent.push([request.taskId, request.revision, request.operationId]);
        return { task: { ...waiting, state: LocalTaskState.DONE, acceptedRevision: 1 } };
      });
      server.handleUnary(TasksService.method.requestDeliveryChanges, async (request) => {
        sent.push([request.taskId, request.revision, request.feedback, request.operationId]);
        return { task: waiting };
      });
      server.handleUnary(TasksService.method.cancelLocalTask, async (request) => {
        sent.push([request.taskId, request.operationId]);
        return { task: waiting };
      });
      server.handleUnary(TasksService.method.answerTaskFailure, async (request) => {
        const { taskId, attemptId, text, restart, operationId } = request;
        sent.push([taskId, attemptId, restart ? "restart" : text, operationId]);
        return { task: waiting };
      });
      server.handleUnary(TasksService.method.openFollowUpTask, async (request) => {
        sent.push([request.taskId, request.attemptId, request.title, request.operationId]);
        return { task: { ...waiting, id: "t2" } };
      });
      server.handleUnary(TasksService.method.discardKeptWorktree, async (request) => {
        sent.push([request.taskId, request.attemptId, request.discardToken]);
        return { task: waiting };
      });
      server.handleUnary(TasksService.method.answerAgentRequest, async (request) => {
        const answers = request.answers.map(({ options, text }) => [options, text]);
        sent.push([request.requestId, answers, request.operationId]);
        return { task: waiting };
      });
      server.handleUnary(TasksService.method.decideAgentGuardrail, async (request) => {
        sent.push([request.requestId, request.approve, request.operationId]);
        return { task: waiting };
      });
      server.handleUnary(TasksService.method.correctAgentAnswer, async (request) => {
        sent.push([request.requestId, request.text, request.operationId]);
        return { task: waiting };
      });
    });
    await editLocalTask(rpc, { taskId: "t1", requirementsVersion: 1, title: "T", description: "" });
    const done = await acceptDelivery(rpc, { taskId: "t1", revision: 1, operationId: "c1" });
    expect(done).toMatchObject({ state: "done", acceptedRevision: 1 });
    await requestDeliveryChanges(rpc, {
      taskId: "t1",
      revision: 1,
      feedback: "Add a test.",
      operationId: "c2",
    });
    await cancelLocalTask(rpc, { taskId: "t1", operationId: "c3" });
    await answerTaskFailure(rpc, {
      taskId: "t1",
      attemptId: "a1",
      text: "Use npm.",
      operationId: "c4",
    });
    const attempt = { taskId: "t1", attemptId: "a1" };
    await answerTaskFailure(rpc, { ...attempt, restart: true, operationId: "c5" });
    const followUp = { ...attempt, title: "Go on", description: "", operationId: "c6" };
    expect(await openFollowUpTask(rpc, followUp)).toMatchObject({ id: "t2" });
    await discardKeptWorktree(rpc, { ...attempt, discardToken: "seen" });
    const about = { taskId: "t1", requestId: "q1" };
    const answers = [{ options: [1], text: "" }];
    await answerAgentRequest(rpc, { ...about, answers, operationId: "c8" });
    await decideAgentGuardrail(rpc, { ...about, approve: true, operationId: "c9" });
    await correctAgentAnswer(rpc, { ...about, text: "Blue.", operationId: "c10" });
    expect(sent).toEqual([
      ["t1", 1, "T"],
      ["t1", 1, "c1"],
      ["t1", 1, "Add a test.", "c2"],
      ["t1", "c3"],
      ["t1", "a1", "Use npm.", "c4"],
      ["t1", "a1", "restart", "c5"],
      ["t1", "a1", "Go on", "c6"],
      ["t1", "a1", "seen"],
      ["q1", [[[1], ""]], "c8"],
      ["q1", true, "c9"],
      ["q1", "Blue.", "c10"],
    ]);
  });

  it("reads what Sigo captured of a result and what the Bot found", async () => {
    const [attempt] = waiting.attempts;
    const evidence = {
      changes: {
        case: "captured" as const,
        value: {
          files: [
            {
              path: "new.ts",
              previousPath: "old.ts",
              kind: ChangedFileKind.RENAMED,
              addedLines: 0,
              removedLines: 2,
            },
            { path: "logo.png", kind: ChangedFileKind.ADDED },
          ],
          totalFiles: 3,
          addedLines: 0,
          removedLines: 2,
          leftOut: [{ path: "video.mov", reason: LeftOutReason.TOO_LARGE }],
        },
      },
      checks: [
        {
          item: "Tests pass",
          finding: ChecklistFinding.MET,
          basis: {
            case: "command" as const,
            value: { command: "npm test", ending: "exit code 0", output: "ok" },
          },
        },
        { item: "Safari works", finding: ChecklistFinding.NOT_VERIFIED, note: "Nobody tried it" },
      ],
    };
    let shown: object = evidence;
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.listLocalTasks, async () => ({
        tasks: [{ ...waiting, attempts: [{ ...attempt, evidence: shown }] }],
      }));
    });
    const read = async () => (await listLocalTasks(rpc, "bot_a")).tasks[0]?.attempts[0]?.evidence;
    expect(await read()).toEqual({
      changes: {
        kind: "captured",
        files: [
          {
            path: "new.ts",
            previousPath: "old.ts",
            kind: "renamed",
            lines: { added: 0, removed: 2 },
          },
          { path: "logo.png", kind: "added" },
        ],
        totalFiles: 3,
        addedLines: 0,
        removedLines: 2,
        leftOut: [{ path: "video.mov", reason: "too_large" }],
      },
      checks: [
        {
          item: "Tests pass",
          finding: "met",
          basis: { kind: "command", command: "npm test", ending: "exit code 0", output: "ok" },
        },
        { item: "Safari works", finding: "not_verified", note: "Nobody tried it" },
      ],
    });
    shown = { changes: { case: "noRepository", value: true } };
    expect(await read()).toEqual({ changes: { kind: "no_repository" }, checks: [] });
    shown = { ...evidence, preview: { title: "Pay page", asleep: true } };
    expect((await read())?.preview).toEqual({ title: "Pay page", asleep: true });

    shown = { ...evidence, checks: [{ item: "Tests pass", finding: ChecklistFinding.MET }] };
    await expect(read()).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("reads what was tried, which result replaced which, and what a Worktree still holds", async () => {
    const [attempt] = waiting.attempts;
    const [revision] = waiting.revisions;
    const task = {
      ...waiting,
      attempts: [
        attempt,
        {
          ...attempt,
          id: "a2",
          state: TaskAttemptState.LOST,
          origin: TaskAttemptOrigin.RESTARTED,
          failure: TaskAttemptFailure.TERMINAL_GONE,
          lentTerminal: undefined,
          botTerminal: { coreId: "core", terminalId: "bot-term", inUse: false },
          conversation: { agent: "claude-code", id: "c1" },
          messageWaits: MessageWaitReason.UNSENT_TEXT,
        },
      ],
      revisions: [
        { ...revision, review: DeliveryReviewState.SUPERSEDED, supersededBy: 2 },
        {
          ...revision,
          number: 2,
          review: DeliveryReviewState.ACCEPTED,
          answer: { answeredAt: 5000 },
        },
      ],
      keptWorktrees: [
        {
          attemptId: "a1",
          directory: "/tmp/w",
          reason: "Something changed after it.",
          changes: {
            files: [
              { path: "a.ts", kind: ChangedFileKind.MODIFIED, addedLines: 1, removedLines: 0 },
            ],
            totalFiles: 1,
            addedLines: 1,
            removedLines: 0,
          },
          discardToken: "seen",
        },
        { attemptId: "a2", directory: "/tmp/v", reason: "Sigo cannot see all of it." },
      ],
    };
    let shown: object = {
      ...task,
      resultDirectory: "/tmp/result",
      branch: { case: "resultBranch", value: "sigo/login" },
    };
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.listLocalTasks, async () => ({ tasks: [shown] }));
    });
    const { tasks } = await listLocalTasks(rpc, "bot_a");
    const [read] = tasks;
    expect(read).toMatchObject({ resultDirectory: "/tmp/result", resultBranch: "sigo/login" });
    expect(read).not.toHaveProperty("resultBranchProblem");
    expect(read?.attempts[1]).toMatchObject({
      origin: "restarted",
      failure: "terminal_gone",
      botTerminal: { coreId: "core", terminalId: "bot-term", inUse: false },
      conversation: { agent: "claude-code", id: "c1" },
      messageWaits: "unsent_text",
    });
    expect(read?.revisions).toMatchObject([
      { review: "superseded", supersededBy: 2 },
      { review: "accepted", answeredAt: 5000 },
    ]);
    expect(read?.keptWorktrees).toEqual([
      {
        attemptId: "a1",
        directory: "/tmp/w",
        reason: "Something changed after it.",
        changes: {
          files: [{ path: "a.ts", kind: "modified", lines: { added: 1, removed: 0 } }],
          totalFiles: 1,
          addedLines: 1,
          removedLines: 0,
          leftOut: [],
        },
        discardToken: "seen",
      },
      { attemptId: "a2", directory: "/tmp/v", reason: "Sigo cannot see all of it." },
    ]);

    shown = { ...task, branch: { case: "resultBranchProblem", value: "Locked." } };
    const [unkept] = (await listLocalTasks(rpc, "bot_a")).tasks;
    expect(unkept).toMatchObject({ resultBranchProblem: "Locked." });
    expect(unkept).not.toHaveProperty("resultBranch");

    shown = { ...task, revisions: [{ ...revision, review: DeliveryReviewState.SUPERSEDED }] };
    await expect(listLocalTasks(rpc, "bot_a")).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("reads the change of one file, or why it has none", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.readDeliveryChange, async ({ path }) => ({
        result:
          path === "a.ts"
            ? { case: "patch" as const, value: "+fixed" }
            : { case: "noPatch" as const, value: NoPatchReason.NOT_TEXT },
      }));
    });
    const read = (path: string) => readDeliveryChange(rpc, { taskId: "t1", attemptId: "a1", path });
    expect(await read("a.ts")).toEqual({ patch: "+fixed" });
    expect(await read("logo.png")).toEqual({ noPatch: "not_text" });
  });

  it("fails on a state this client does not know", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.listLocalTasks, async () => ({
        tasks: [{ ...waiting, state: 99 as LocalTaskState }],
      }));
    });
    await expect(listLocalTasks(rpc, "bot_a")).rejects.toMatchObject({ kind: "invalid_response" });
  });
});
