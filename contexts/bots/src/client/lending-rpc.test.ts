import {
  AgentPermissionMode,
  TasksService,
  CannotLendReason,
  LendProposalState,
  LocalTaskState,
  RequirementsGiving,
} from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { describe, expect, it } from "vitest";

import { checkLendable, dismissLendProposal, lendTerminal, takeBackTerminal } from "../client.ts";
import { listLocalTasks } from "./local-tasks-rpc.ts";

const terminal = { coreId: "core", terminalId: "t1" };

const lentTask = {
  id: "task",
  botId: "bot",
  title: "SIGO-13 wrap-up",
  requirementsVersion: 1,
  state: LocalTaskState.WORKING,
  lent: {
    terminal,
    terminalTitle: "SIGO-13 wrap-up",
    inUse: true,
    lentAt: 1000,
    lentOn: "iPhone",
    giving: RequirementsGiving.WAITS_FOR_FIELD,
  },
};

describe("asking whether a terminal can be lent", () => {
  it("gives the Bots and what the agent does without asking", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.checkLendable, async (request) => {
        expect(request.terminal).toMatchObject(terminal);
        return {
          agentName: "Claude Code",
          permissionMode: AgentPermissionMode.DOES_NOT_ASK,
          bots: [{ botId: "bot", name: "Iris", avatar: { seed: 7, tone: 2 }, modelReady: true }],
        };
      });
    });
    expect(await checkLendable(rpc, terminal)).toEqual({
      reason: null,
      agentName: "Claude Code",
      machineName: "",
      permissionMode: "doesNotAsk",
      bots: [{ botId: "bot", name: "Iris", avatar: { seed: 7, tone: 2 }, modelReady: true }],
      loan: null,
    });
  });

  it("shows the current Assignee when the terminal is already lent", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.checkLendable, async () => ({
        reason: CannotLendReason.ALREADY_LENT,
        loan: {
          terminal,
          assignee: { target: { case: "bot", value: { id: "bot", name: "Iris" } } },
          taskId: "task",
          since: 1000,
          lentOn: "iPhone",
        },
      }));
    });
    expect((await checkLendable(rpc, terminal)).loan).toEqual({
      botName: "Iris",
      since: 1000,
      lentOn: "iPhone",
    });
  });

  it("reads what a newer computer says as neither lendable nor safe", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.checkLendable, async () => ({
        reason: 99 as CannotLendReason,
        permissionMode: 99 as AgentPermissionMode,
      }));
    });
    expect(await checkLendable(rpc, terminal)).toMatchObject({
      reason: "other",
      permissionMode: "unknown",
    });
  });
});

describe("lending and taking back", () => {
  it("sends the click with its device and reads the loan of the Task", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.lendTerminal, async (request) => {
        expect(request).toMatchObject({
          terminal,
          botId: "bot",
          proposalId: "p1",
          deviceLabel: "iPhone",
          operationId: "click",
        });
        expect(request.taskId).toBeUndefined();
        return { task: lentTask };
      });
    });
    const request = { terminal, botId: "bot", proposalId: "p1", deviceLabel: "iPhone" };
    expect((await lendTerminal(rpc, { ...request, operationId: "click" })).lent).toEqual({
      terminal,
      terminalTitle: "SIGO-13 wrap-up",
      inUse: true,
      lentAt: 1000,
      lentOn: "iPhone",
      giving: "waits_for_field",
    });
  });

  it("refuses a loan whose progress it cannot read", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.lendTerminal, async () => ({
        task: { ...lentTask, lent: { ...lentTask.lent, giving: RequirementsGiving.UNSPECIFIED } },
      }));
    });
    await expect(
      lendTerminal(rpc, { terminal, botId: "bot", deviceLabel: "", operationId: "click" }),
    ).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("takes a terminal back and dismisses a proposal by its Bot", async () => {
    const asked: unknown[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.takeBackTerminal, async (request) => {
        asked.push([request.terminal?.terminalId, request.operationId]);
        return {};
      });
      server.handleUnary(TasksService.method.dismissLendProposal, async (request) => {
        asked.push([request.botId, request.proposalId]);
        return {};
      });
    });
    await takeBackTerminal(rpc, { terminal, operationId: "click" });
    await dismissLendProposal(rpc, { botId: "bot", proposalId: "p1" });
    expect(asked).toEqual([
      ["t1", "click"],
      ["bot", "p1"],
    ]);
  });

  it("lists only the proposals that have something to show", async () => {
    const proposal = {
      botId: "bot",
      candidates: [
        {
          terminal,
          title: "Wrap-up",
          agentName: "Codex",
          permissionMode: AgentPermissionMode.ASKS,
        },
      ],
      remote: [{ title: "Bench", machineName: "vps-tokyo" }],
      createdAt: 5,
    };
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(TasksService.method.listLocalTasks, async () => ({
        lendProposals: [
          { ...proposal, id: "open", state: LendProposalState.OPEN },
          { ...proposal, id: "gone", state: LendProposalState.DISMISSED },
          { ...proposal, id: "old", state: LendProposalState.REPLACED },
          { ...proposal, id: "lent", state: LendProposalState.LENT, taskId: "task" },
        ],
      }));
    });
    const { proposals: listed } = await listLocalTasks(rpc, "bot");
    expect(listed.map(({ id, state, taskId }) => [id, state, taskId])).toEqual([
      ["open", "open", undefined],
      ["lent", "lent", "task"],
    ]);
    expect(listed[0]).toMatchObject({
      candidates: [{ title: "Wrap-up", permissionMode: "asks" }],
      remote: [{ title: "Bench", machineName: "vps-tokyo" }],
    });
  });
});
