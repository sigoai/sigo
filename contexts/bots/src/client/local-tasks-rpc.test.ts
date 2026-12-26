import {
  BotsService,
  DeliveryReviewState,
  LocalTaskState,
  TaskAttemptState,
} from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { describe, expect, it } from "vitest";

import {
  acceptDelivery,
  answerTaskFailure,
  cancelLocalTask,
  editLocalTask,
  listLocalTasks,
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
      lentTerminal: { coreId: "core", terminalId: "term" },
      requirementsVersion: 1,
      createdAt: 1000,
      startedAt: 2000,
      endedAt: 3000,
    },
  ],
  revisions: [
    { number: 1, attemptId: "a1", review: DeliveryReviewState.OPEN, summary: "Fixed it" },
  ],
  openDecisions: [{ decision: { case: "reviewRevision" as const, value: 1 } }],
};

describe("Local Tasks client", () => {
  it("lists a Task with its work and what waits for the owner", async () => {
    const asked: string[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(BotsService.method.listLocalTasks, async ({ botId }) => {
        asked.push(botId);
        return { tasks: [waiting] };
      });
    });
    expect(await listLocalTasks(rpc, "bot_a")).toEqual([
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
            lentTerminal: { coreId: "core", terminalId: "term" },
            requirementsVersion: 1,
            createdAt: 1000,
            startedAt: 2000,
            endedAt: 3000,
          },
        ],
        revisions: [{ number: 1, attemptId: "a1", review: "open", summary: "Fixed it" }],
        openDecisions: [{ kind: "review", revision: 1 }],
      },
    ]);
    expect(asked).toEqual(["bot_a"]);
  });

  it("sends each decision with what the person saw and the ID of the click", async () => {
    const sent: unknown[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(BotsService.method.editLocalTask, async (request) => {
        sent.push([request.taskId, request.requirementsVersion, request.title]);
        return { task: waiting };
      });
      server.handleUnary(BotsService.method.acceptDelivery, async (request) => {
        sent.push([request.taskId, request.revision, request.operationId]);
        return { task: { ...waiting, state: LocalTaskState.DONE, acceptedRevision: 1 } };
      });
      server.handleUnary(BotsService.method.requestDeliveryChanges, async (request) => {
        sent.push([request.taskId, request.revision, request.feedback, request.operationId]);
        return { task: waiting };
      });
      server.handleUnary(BotsService.method.cancelLocalTask, async (request) => {
        sent.push([request.taskId, request.operationId]);
        return { task: waiting };
      });
      server.handleUnary(BotsService.method.answerTaskFailure, async (request) => {
        sent.push([request.taskId, request.attemptId, request.text, request.operationId]);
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
    expect(sent).toEqual([
      ["t1", 1, "T"],
      ["t1", 1, "c1"],
      ["t1", 1, "Add a test.", "c2"],
      ["t1", "c3"],
      ["t1", "a1", "Use npm.", "c4"],
    ]);
  });

  it("fails on a state this client does not know", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(BotsService.method.listLocalTasks, async () => ({
        tasks: [{ ...waiting, state: 99 as LocalTaskState }],
      }));
    });
    await expect(listLocalTasks(rpc, "bot_a")).rejects.toMatchObject({ kind: "invalid_response" });
  });
});
