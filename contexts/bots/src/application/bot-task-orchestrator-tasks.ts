import { randomUUID } from "node:crypto";

import {
  formatWorkedDuration,
  projectBotTasksToInbox,
  type BotActivityEntry,
  type BotConversationItem,
  type BotDecisionCardView,
  type BotDelegatedAnswer,
  type BotSummary,
  type BotTask,
  type BotTaskCriterion,
  type BotTaskInboxEntry,
  type BotTaskStatus,
  type CreateBotTaskRequest,
  type CreateBotTaskResponse,
  type UpdateBotTaskRequest,
  type UpdateBotTaskResponse,
} from "../contract.ts";
import type { BotRunRow } from "../infrastructure/bot-task-store.ts";
import type { CardOperations } from "./bot-task-orchestrator-cards.ts";
import type { BotTaskOrchestratorDeps } from "./bot-task-orchestrator-types.ts";
import { toDecisionCardView } from "./bot-task-orchestrator-view.ts";

export interface OrchestratorState {
  readonly staleReasons: Map<string, string>;
  readonly runRetryHistory: Map<string, string[]>;
}

export interface TaskOperations {
  listTasks(botId?: string): BotTask[];
  listDecisionCards(botId: string): BotDecisionCardView[];
  listDelegatedAnswers(botId: string): BotDelegatedAnswer[];
  listInboxEntries(): BotTaskInboxEntry[];
  startRunForTask(
    taskId: string,
    options?: {
      readonly command?: string | undefined;
      readonly cwd?: string | undefined;
      readonly branch?: string | undefined;
    },
  ): Promise<
    | {
        readonly task: BotTask;
        readonly run: import("../infrastructure/bot-task-store.ts").BotRunRow;
      }
    | undefined
  >;
  createTask(input: CreateBotTaskRequest): Promise<CreateBotTaskResponse>;
  updateTask(input: UpdateBotTaskRequest): Promise<UpdateBotTaskResponse | undefined>;
  emitBotAndTask(botId: string, task: BotTask): import("../contract.ts").BotSummary;
  appendActivityEntry(
    botId: string,
    turnId: string,
    entry: BotActivityEntry,
    durationMs: number,
  ): { readonly item: BotConversationItem; readonly bot: BotSummary };
}

export function createTaskOperations(
  deps: BotTaskOrchestratorDeps,
  state: OrchestratorState,
  getCards: () => CardOperations,
): TaskOperations {
  function emitBotAndTask(botId: string, task: BotTask): BotSummary {
    const bot = deps.store.getBot(botId);
    if (!bot) throw new Error(`Bot "${botId}" missing after task update.`);
    deps.emit({
      kind: "task_updated",
      revision: deps.nextRev(),
      botId,
      task,
      bot,
    });
    deps.emit({
      kind: "bots_updated",
      revision: deps.nextRev(),
      bots: deps.listBots(),
    });
    return bot;
  }

  function appendActivityEntry(
    botId: string,
    turnId: string,
    entry: BotActivityEntry,
    durationMs: number,
  ): { readonly item: BotConversationItem; readonly bot: BotSummary } {
    const timestamp = deps.now();
    const res = deps.store.appendItem(
      botId,
      {
        kind: "activity_summary",
        id: `item_${randomUUID().slice(0, 12)}`,
        turnId,
        label: formatWorkedDuration(durationMs),
        durationMs,
        entries: [entry],
        createdAt: timestamp,
      },
      { activityAt: timestamp },
    );
    deps.emit({
      kind: "conversation_item",
      revision: deps.nextRev(),
      botId,
      item: res.item,
    });
    deps.emit({
      kind: "bots_updated",
      revision: deps.nextRev(),
      bots: deps.listBots(),
    });
    return res;
  }

  function listTasks(botId?: string): BotTask[] {
    return deps.taskStore.listTasks(botId);
  }

  function listDecisionCards(botId: string): BotDecisionCardView[] {
    return deps.decisionStore
      .list({ scopeId: botId })
      .map((card) => toDecisionCardView(card, state.staleReasons));
  }

  function listDelegatedAnswers(botId: string): BotDelegatedAnswer[] {
    return deps.taskStore.listDelegatedAnswers(botId);
  }

  function listInboxEntries(): BotTaskInboxEntry[] {
    const bots = deps.listBots();
    const tasks = deps.taskStore.listTasks();
    const pendingCards = deps.decisionStore
      .list({ status: "pending" })
      .map((card) => toDecisionCardView(card, state.staleReasons));
    return projectBotTasksToInbox(bots, tasks, pendingCards);
  }

  async function startRunForTask(
    taskId: string,
    options?: {
      readonly command?: string | undefined;
      readonly cwd?: string | undefined;
      readonly branch?: string | undefined;
    },
  ): Promise<{ readonly task: BotTask; readonly run: BotRunRow } | undefined> {
    if (!deps.runPort) return undefined;
    const task = deps.taskStore.getTask(taskId);
    if (!task) return undefined;
    const bot = deps.store.getBot(task.botId);
    if (!bot) return undefined;

    const attempt = task.attemptCount + 1;
    const runId = `run_${randomUUID().slice(0, 12)}`;
    const startedAt = deps.now();
    const spawned = await deps.runPort.spawnRun({
      botId: bot.id,
      taskId: task.id,
      taskNumber: task.number,
      runId,
      title: task.title,
      agentDriver: bot.agentDriver,
      ...(options?.command !== undefined && { command: options.command }),
      ...(options?.cwd !== undefined && { cwd: options.cwd }),
      ...(options?.branch !== undefined && { branch: options.branch }),
    });

    const terminalRef = {
      environmentId: deps.environmentId,
      coreId: spawned.coreId,
      address: spawned.terminalAddress,
      ...(spawned.spaceId !== undefined && { spaceId: spawned.spaceId }),
    };

    const { updatedTask, run } = deps.store.sqlite.transaction((tx) => {
      const inserted = deps.taskStore.insertRun(
        {
          id: runId,
          taskId: task.id,
          botId: bot.id,
          attempt,
          coreId: spawned.coreId,
          terminalAddress: spawned.terminalAddress,
          ...(spawned.spaceId !== undefined && { spaceId: spawned.spaceId }),
          ...(spawned.worktreePath !== undefined && { worktreePath: spawned.worktreePath }),
          ...(spawned.branch !== undefined && { branch: spawned.branch }),
          command: spawned.command,
          startedAt,
        },
        tx,
      );
      const nextTask = deps.taskStore.updateTask(
        task.id,
        {
          status: "in_progress",
          waitingReason: null,
          activeTerminal: terminalRef,
          attemptCount: attempt,
          updatedAt: startedAt,
        },
        tx,
      );
      if (!nextTask) throw new Error(`Task "${task.id}" disappeared while attaching terminal.`);
      return { updatedTask: nextTask, run: inserted };
    });

    emitBotAndTask(bot.id, updatedTask);
    return { task: updatedTask, run };
  }

  async function createTask(input: CreateBotTaskRequest): Promise<CreateBotTaskResponse> {
    const bot = deps.store.getBot(input.botId);
    if (!bot) throw new Error(`Bot "${input.botId}" not found.`);
    const timestamp = deps.now();
    const criteria: BotTaskCriterion[] = (input.acceptanceCriteria ?? []).map((text, index) => ({
      id: `ac_${index + 1}`,
      text,
      status: "pending",
    }));

    let task = deps.taskStore.createTask({
      botId: input.botId,
      title: input.title,
      source: input.source ?? "conversation",
      acceptanceCriteria: criteria,
      status: input.startSession === false ? "planned" : "in_progress",
      now: timestamp,
    });

    if (input.startSession !== false && deps.runPort) {
      try {
        const started = await startRunForTask(task.id, {
          ...(input.command !== undefined && { command: input.command }),
          ...(input.cwd !== undefined && { cwd: input.cwd }),
        });
        if (started) {
          task = started.task;
        }
      } catch {
        // Keep the created task even if no core is connected yet (e.g. local core offline in tests).
      }
    }

    const updatedBot = emitBotAndTask(input.botId, task);
    return { bot: updatedBot, task };
  }

  async function updateTask(
    input: UpdateBotTaskRequest,
  ): Promise<UpdateBotTaskResponse | undefined> {
    const existing = deps.taskStore.getTask(input.taskId);
    if (!existing || existing.botId !== input.botId) return undefined;
    const timestamp = deps.now();

    if (input.action === "mark_read") {
      const updated = deps.taskStore.updateTask(input.taskId, { read: true, updatedAt: timestamp });
      if (!updated) return undefined;
      const bot = emitBotAndTask(input.botId, updated);
      return { bot, task: updated };
    }

    if (input.action === "cancel") {
      if (existing.activeTerminal && deps.runPort) {
        await deps.runPort.stopRun(existing.activeTerminal).catch(() => undefined);
      }
      const updated = deps.store.sqlite.transaction((tx) => {
        for (const run of deps.taskStore.listRunsForTask(existing.id, tx)) {
          if (run.status === "running" || run.status === "blocked") {
            deps.taskStore.updateRun(
              run.id,
              { status: "canceled", finishedAt: timestamp, exitSummary: "Canceled by user" },
              tx,
            );
          }
        }
        return deps.taskStore.updateTask(
          existing.id,
          {
            status: "canceled",
            waitingReason: null,
            completedAt: timestamp,
            updatedAt: timestamp,
          },
          tx,
        );
      });
      if (!updated) return undefined;
      getCards().invalidateTaskPendingCards(
        input.botId,
        existing.id,
        `Expired · task #${existing.number} was canceled by you`,
      );
      const bot = emitBotAndTask(input.botId, updated);
      return { bot, task: updated };
    }

    const nextStatus: BotTaskStatus = input.status ?? existing.status;
    const updated = deps.taskStore.updateTask(input.taskId, {
      status: nextStatus,
      ...(input.criteria !== undefined && { acceptanceCriteria: input.criteria }),
      ...(nextStatus === "done" && { completedAt: timestamp, read: false }),
      updatedAt: timestamp,
    });
    if (!updated) return undefined;
    const bot = emitBotAndTask(input.botId, updated);
    return { bot, task: updated };
  }

  return {
    listTasks,
    listDecisionCards,
    listDelegatedAnswers,
    listInboxEntries,
    startRunForTask,
    createTask,
    updateTask,
    emitBotAndTask,
    appendActivityEntry,
  };
}
