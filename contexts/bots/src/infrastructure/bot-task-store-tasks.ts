import { randomUUID } from "node:crypto";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import type {
  BotTask,
  BotTaskCriterion,
  BotTaskStatus,
  BotTaskWaitingReason,
  BotTerminalRef,
} from "../contract.ts";
import { mapTaskRow, type CreateTaskStoreInput } from "./bot-task-store-rows.ts";

export interface TaskMethods {
  listTasks(botId?: string, executor?: SqliteExecutor): BotTask[];
  getTask(taskId: string, executor?: SqliteExecutor): BotTask | undefined;
  createTask(input: CreateTaskStoreInput, executor?: SqliteExecutor): BotTask;
  updateTask(
    taskId: string,
    patch: {
      readonly status?: BotTaskStatus | undefined;
      readonly waitingReason?: BotTaskWaitingReason | null | undefined;
      readonly activeTerminal?: BotTerminalRef | null | undefined;
      readonly attemptCount?: number | undefined;
      readonly retryCount?: number | undefined;
      readonly read?: boolean | undefined;
      readonly prUrl?: string | null | undefined;
      readonly prLabel?: string | null | undefined;
      readonly acceptanceCriteria?: readonly BotTaskCriterion[] | undefined;
      readonly completedAt?: number | null | undefined;
      readonly updatedAt: number;
    },
    executor?: SqliteExecutor,
  ): BotTask | undefined;
}

export function createTaskMethods(
  sqlite: SqliteStore,
  environmentId: string,
  syncBotTaskCounts: (botId: string, executor?: SqliteExecutor) => void,
): TaskMethods {
  function execOf(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  function listTasks(botId?: string, executor?: SqliteExecutor): BotTask[] {
    const ex = execOf(executor);
    const rows =
      botId !== undefined
        ? ex.all("SELECT * FROM bot_tasks WHERE bot_id = ? ORDER BY number DESC", botId)
        : ex.all("SELECT * FROM bot_tasks ORDER BY updated_at DESC, number DESC");
    return rows.map((row) => mapTaskRow(row, environmentId));
  }

  function getTask(taskId: string, executor?: SqliteExecutor): BotTask | undefined {
    const row = execOf(executor).get("SELECT * FROM bot_tasks WHERE id = ?", taskId);
    return row ? mapTaskRow(row, environmentId) : undefined;
  }

  function createTask(input: CreateTaskStoreInput, executor?: SqliteExecutor): BotTask {
    const run = (tx: SqliteExecutor): BotTask => {
      const botRow = tx.get("SELECT next_task_number FROM bot_bots WHERE id = ?", input.botId);
      if (!botRow) throw new Error(`Bot "${input.botId}" not found while creating task.`);
      const nextNum = Math.max(1, Number(botRow["next_task_number"] ?? 1));
      tx.run(
        "UPDATE bot_bots SET next_task_number = ?, updated_at = ? WHERE id = ?",
        nextNum + 1,
        input.now,
        input.botId,
      );
      const id = input.id ?? `task_${randomUUID().slice(0, 12)}`;
      tx.run(
        `INSERT INTO bot_tasks (
          id, bot_id, number, title, source, acceptance_criteria_json,
          status, waiting_reason, attempt_count, retry_count, max_retries,
          active_core_id, active_terminal_address, active_space_id,
          pr_url, pr_label, read, created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, ?, NULL, NULL, NULL, NULL, NULL, 0, ?, ?, NULL)`,
        id,
        input.botId,
        nextNum,
        input.title,
        input.source,
        JSON.stringify(input.acceptanceCriteria),
        input.status,
        input.maxRetries ?? 2,
        input.now,
        input.now,
      );
      syncBotTaskCounts(input.botId, tx);
      const created = getTask(id, tx);
      if (!created) throw new Error(`Inserted task "${id}" could not be reloaded.`);
      return created;
    };
    return executor ? run(executor) : sqlite.transaction(run);
  }

  function updateTask(
    taskId: string,
    patch: {
      readonly status?: BotTaskStatus | undefined;
      readonly waitingReason?: BotTaskWaitingReason | null | undefined;
      readonly activeTerminal?: BotTerminalRef | null | undefined;
      readonly attemptCount?: number | undefined;
      readonly retryCount?: number | undefined;
      readonly read?: boolean | undefined;
      readonly prUrl?: string | null | undefined;
      readonly prLabel?: string | null | undefined;
      readonly acceptanceCriteria?: readonly BotTaskCriterion[] | undefined;
      readonly completedAt?: number | null | undefined;
      readonly updatedAt: number;
    },
    executor?: SqliteExecutor,
  ): BotTask | undefined {
    const run = (tx: SqliteExecutor): BotTask | undefined => {
      const existing = getTask(taskId, tx);
      if (!existing) return undefined;
      const sets: string[] = ["updated_at = ?"];
      const params: Array<string | number | null> = [patch.updatedAt];

      if (patch.status !== undefined) {
        sets.push("status = ?");
        params.push(patch.status);
      }
      if (patch.waitingReason !== undefined) {
        sets.push("waiting_reason = ?");
        params.push(patch.waitingReason);
      }
      if (patch.activeTerminal !== undefined) {
        sets.push("active_core_id = ?", "active_terminal_address = ?", "active_space_id = ?");
        params.push(
          patch.activeTerminal?.coreId ?? null,
          patch.activeTerminal?.address ?? null,
          patch.activeTerminal?.spaceId ?? null,
        );
      }
      if (patch.attemptCount !== undefined) {
        sets.push("attempt_count = ?");
        params.push(patch.attemptCount);
      }
      if (patch.retryCount !== undefined) {
        sets.push("retry_count = ?");
        params.push(patch.retryCount);
      }
      if (patch.read !== undefined) {
        sets.push("read = ?");
        params.push(patch.read ? 1 : 0);
      }
      if (patch.prUrl !== undefined) {
        sets.push("pr_url = ?");
        params.push(patch.prUrl);
      }
      if (patch.prLabel !== undefined) {
        sets.push("pr_label = ?");
        params.push(patch.prLabel);
      }
      if (patch.acceptanceCriteria !== undefined) {
        sets.push("acceptance_criteria_json = ?");
        params.push(JSON.stringify(patch.acceptanceCriteria));
      }
      if (patch.completedAt !== undefined) {
        sets.push("completed_at = ?");
        params.push(patch.completedAt);
      }

      params.push(taskId);
      tx.run(`UPDATE bot_tasks SET ${sets.join(", ")} WHERE id = ?`, ...params);
      syncBotTaskCounts(existing.botId, tx);
      return getTask(taskId, tx);
    };
    return executor ? run(executor) : sqlite.transaction(run);
  }

  return { listTasks, getTask, createTask, updateTask };
}
