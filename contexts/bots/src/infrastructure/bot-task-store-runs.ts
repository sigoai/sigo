import { randomUUID } from "node:crypto";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import type {
  BotAutonomyLevel,
  BotDelegatedAnswer,
  BotGuardrailRule,
  BotRunRecord,
} from "../contract.ts";
import {
  mapDelegatedRow,
  mapRunRow,
  type BotRunRow,
  type InsertDelegatedAnswerInput,
  type InsertRunStoreInput,
} from "./bot-task-store-rows.ts";

export interface RunMethods {
  insertRun(input: InsertRunStoreInput, executor?: SqliteExecutor): BotRunRow;
  getRun(runId: string, executor?: SqliteExecutor): BotRunRow | undefined;
  listRunsForTask(taskId: string, executor?: SqliteExecutor): BotRunRow[];
  listActiveRuns(executor?: SqliteExecutor): BotRunRow[];
  findRunByTerminal(
    coreId: string,
    terminalAddress: string,
    executor?: SqliteExecutor,
  ): BotRunRow | undefined;
  updateRun(
    runId: string,
    patch: {
      readonly status?: BotRunRecord["status"] | undefined;
      readonly finishedAt?: number | null | undefined;
      readonly exitSummary?: string | null | undefined;
      readonly lastPromptKey?: string | null | undefined;
    },
    executor?: SqliteExecutor,
  ): BotRunRow | undefined;
  insertDelegatedAnswer(
    input: InsertDelegatedAnswerInput,
    executor?: SqliteExecutor,
  ): BotDelegatedAnswer;
  listDelegatedAnswers(botId: string, executor?: SqliteExecutor): BotDelegatedAnswer[];
  getDelegatedAnswer(id: string, executor?: SqliteExecutor): BotDelegatedAnswer | undefined;
  correctDelegatedAnswer(
    id: string,
    correctionText: string,
    correctedAt: number,
    executor?: SqliteExecutor,
  ): BotDelegatedAnswer | undefined;
  updateBotPolicy(
    botId: string,
    patch: {
      readonly autonomyLevel?: BotAutonomyLevel | undefined;
      readonly guardrails?: readonly BotGuardrailRule[] | undefined;
      readonly now: number;
    },
    executor?: SqliteExecutor,
  ): boolean;
  syncBotTaskCounts(
    botId: string,
    executor?: SqliteExecutor,
  ): {
    readonly needsYouCount: number;
    readonly inProgressCount: number;
  };
}

export function createRunMethods(sqlite: SqliteStore): RunMethods {
  function execOf(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  function insertRun(input: InsertRunStoreInput, executor?: SqliteExecutor): BotRunRow {
    const ex = execOf(executor);
    ex.run(
      `INSERT INTO bot_runs (
        id, task_id, bot_id, attempt, status, core_id, terminal_address,
        space_id, worktree_path, branch, command, started_at, finished_at, exit_summary, last_prompt_key
      ) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`,
      input.id,
      input.taskId,
      input.botId,
      input.attempt,
      input.coreId,
      input.terminalAddress,
      input.spaceId ?? null,
      input.worktreePath ?? null,
      input.branch ?? null,
      input.command ?? null,
      input.startedAt,
    );
    const created = getRun(input.id, ex);
    if (!created) throw new Error(`Inserted run "${input.id}" could not be reloaded.`);
    return created;
  }

  function getRun(runId: string, executor?: SqliteExecutor): BotRunRow | undefined {
    const row = execOf(executor).get("SELECT * FROM bot_runs WHERE id = ?", runId);
    return row ? mapRunRow(row) : undefined;
  }

  function listRunsForTask(taskId: string, executor?: SqliteExecutor): BotRunRow[] {
    const rows = execOf(executor).all(
      "SELECT * FROM bot_runs WHERE task_id = ? ORDER BY attempt ASC",
      taskId,
    );
    return rows.map((row) => mapRunRow(row));
  }

  function listActiveRuns(executor?: SqliteExecutor): BotRunRow[] {
    const rows = execOf(executor).all(
      "SELECT * FROM bot_runs WHERE status IN ('running', 'blocked') ORDER BY started_at ASC",
    );
    return rows.map((row) => mapRunRow(row));
  }

  function findRunByTerminal(
    coreId: string,
    terminalAddress: string,
    executor?: SqliteExecutor,
  ): BotRunRow | undefined {
    const row = execOf(executor).get(
      "SELECT * FROM bot_runs WHERE core_id = ? AND terminal_address = ? ORDER BY started_at DESC LIMIT 1",
      coreId,
      terminalAddress,
    );
    return row ? mapRunRow(row) : undefined;
  }

  function updateRun(
    runId: string,
    patch: {
      readonly status?: BotRunRecord["status"] | undefined;
      readonly finishedAt?: number | null | undefined;
      readonly exitSummary?: string | null | undefined;
      readonly lastPromptKey?: string | null | undefined;
    },
    executor?: SqliteExecutor,
  ): BotRunRow | undefined {
    const ex = execOf(executor);
    const sets: string[] = [];
    const params: Array<string | number | null> = [];
    if (patch.status !== undefined) {
      sets.push("status = ?");
      params.push(patch.status);
    }
    if (patch.finishedAt !== undefined) {
      sets.push("finished_at = ?");
      params.push(patch.finishedAt);
    }
    if (patch.exitSummary !== undefined) {
      sets.push("exit_summary = ?");
      params.push(patch.exitSummary);
    }
    if (patch.lastPromptKey !== undefined) {
      sets.push("last_prompt_key = ?");
      params.push(patch.lastPromptKey);
    }
    if (sets.length === 0) return getRun(runId, ex);
    params.push(runId);
    ex.run(`UPDATE bot_runs SET ${sets.join(", ")} WHERE id = ?`, ...params);
    return getRun(runId, ex);
  }

  function insertDelegatedAnswer(
    input: InsertDelegatedAnswerInput,
    executor?: SqliteExecutor,
  ): BotDelegatedAnswer {
    const ex = execOf(executor);
    const id = input.id ?? `del_${randomUUID().slice(0, 12)}`;
    ex.run(
      `INSERT INTO bot_delegated_answers (
        id, bot_id, task_id, task_number, run_id, question, answer, policy_reason,
        corrected, correction_text, corrected_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?)`,
      id,
      input.botId,
      input.taskId,
      input.taskNumber,
      input.runId ?? null,
      input.question,
      input.answer,
      input.policyReason,
      input.createdAt,
    );
    const created = getDelegatedAnswer(id, ex);
    if (!created) throw new Error(`Inserted delegated answer "${id}" could not be reloaded.`);
    return created;
  }

  function listDelegatedAnswers(botId: string, executor?: SqliteExecutor): BotDelegatedAnswer[] {
    const rows = execOf(executor).all(
      "SELECT * FROM bot_delegated_answers WHERE bot_id = ? ORDER BY created_at DESC",
      botId,
    );
    return rows.map((row) => mapDelegatedRow(row));
  }

  function getDelegatedAnswer(
    id: string,
    executor?: SqliteExecutor,
  ): BotDelegatedAnswer | undefined {
    const row = execOf(executor).get("SELECT * FROM bot_delegated_answers WHERE id = ?", id);
    return row ? mapDelegatedRow(row) : undefined;
  }

  function correctDelegatedAnswer(
    id: string,
    correctionText: string,
    correctedAt: number,
    executor?: SqliteExecutor,
  ): BotDelegatedAnswer | undefined {
    const ex = execOf(executor);
    const res = ex.run(
      "UPDATE bot_delegated_answers SET corrected = 1, correction_text = ?, corrected_at = ? WHERE id = ?",
      correctionText,
      correctedAt,
      id,
    );
    if (res.changes === 0) return undefined;
    return getDelegatedAnswer(id, ex);
  }

  function updateBotPolicy(
    botId: string,
    patch: {
      readonly autonomyLevel?: BotAutonomyLevel | undefined;
      readonly guardrails?: readonly BotGuardrailRule[] | undefined;
      readonly now: number;
    },
    executor?: SqliteExecutor,
  ): boolean {
    const ex = execOf(executor);
    const sets: string[] = ["updated_at = ?"];
    const params: Array<string | number> = [patch.now];
    if (patch.autonomyLevel !== undefined) {
      sets.push("autonomy_level = ?");
      params.push(patch.autonomyLevel);
    }
    if (patch.guardrails !== undefined) {
      sets.push("guardrails_json = ?");
      params.push(JSON.stringify(patch.guardrails));
    }
    params.push(botId);
    const res = ex.run(`UPDATE bot_bots SET ${sets.join(", ")} WHERE id = ?`, ...params);
    return res.changes > 0;
  }

  function syncBotTaskCounts(
    botId: string,
    executor?: SqliteExecutor,
  ): { readonly needsYouCount: number; readonly inProgressCount: number } {
    const ex = execOf(executor);
    const needsRow = ex.get(
      "SELECT COUNT(*) AS count FROM bot_tasks WHERE bot_id = ? AND status = 'needs_you'",
      botId,
    );
    const pendingCardRow = ex.get(
      "SELECT COUNT(*) AS count FROM bot_decision_cards WHERE scope_id = ? AND status = 'pending' AND kind != 'setting'",
      botId,
    );
    const progressRow = ex.get(
      "SELECT COUNT(*) AS count FROM bot_tasks WHERE bot_id = ? AND status IN ('in_progress', 'waiting')",
      botId,
    );
    const taskNeeds = Number(needsRow?.["count"] ?? 0);
    const cardNeeds = Number(pendingCardRow?.["count"] ?? 0);
    const needsYouCount = Math.max(taskNeeds, cardNeeds);
    const inProgressCount = Number(progressRow?.["count"] ?? 0);
    ex.run(
      "UPDATE bot_bots SET needs_you_count = ?, in_progress_count = ? WHERE id = ?",
      needsYouCount,
      inProgressCount,
      botId,
    );
    return { needsYouCount, inProgressCount };
  }

  return {
    insertRun,
    getRun,
    listRunsForTask,
    listActiveRuns,
    findRunByTerminal,
    updateRun,
    insertDelegatedAnswer,
    listDelegatedAnswers,
    getDelegatedAnswer,
    correctDelegatedAnswer,
    updateBotPolicy,
    syncBotTaskCounts,
  };
}
