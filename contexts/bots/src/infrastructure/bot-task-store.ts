import { randomUUID } from "node:crypto";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  botAutonomyLevelSchema,
  botGuardrailRuleSchema,
  botTaskCriterionSchema,
  botTaskStatusSchema,
  botTaskWaitingReasonSchema,
  createDefaultBotGuardrails,
  type BotAutonomyLevel,
  type BotDelegatedAnswer,
  type BotGuardrailRule,
  type BotRunRecord,
  type BotTask,
  type BotTaskCriterion,
  type BotTaskStatus,
  type BotTaskWaitingReason,
  type BotTerminalRef,
} from "../contract.ts";

const taskRowSchema = z.object({
  id: z.string(),
  bot_id: z.string(),
  number: z.number().int(),
  title: z.string(),
  source: z.string(),
  acceptance_criteria_json: z.string(),
  status: botTaskStatusSchema,
  waiting_reason: botTaskWaitingReasonSchema.nullable(),
  attempt_count: z.number().int(),
  retry_count: z.number().int(),
  max_retries: z.number().int(),
  active_core_id: z.string().nullable(),
  active_terminal_address: z.string().nullable(),
  active_space_id: z.string().nullable(),
  pr_url: z.string().nullable(),
  pr_label: z.string().nullable(),
  read: z.number().int(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
  completed_at: z.number().int().nullable(),
});

const runRowSchema = z.object({
  id: z.string(),
  task_id: z.string(),
  bot_id: z.string(),
  attempt: z.number().int(),
  status: z.enum(["running", "blocked", "succeeded", "failed", "canceled"]),
  core_id: z.string(),
  terminal_address: z.string(),
  space_id: z.string().nullable(),
  worktree_path: z.string().nullable(),
  branch: z.string().nullable(),
  command: z.string().nullable(),
  started_at: z.number().int(),
  finished_at: z.number().int().nullable(),
  exit_summary: z.string().nullable(),
  last_prompt_key: z.string().nullable(),
});

const delegatedRowSchema = z.object({
  id: z.string(),
  bot_id: z.string(),
  task_id: z.string(),
  task_number: z.number().int(),
  run_id: z.string().nullable(),
  question: z.string(),
  answer: z.string(),
  policy_reason: z.string(),
  corrected: z.number().int(),
  correction_text: z.string().nullable(),
  corrected_at: z.number().int().nullable(),
  created_at: z.number().int(),
});

export interface BotRunRow extends BotRunRecord {
  readonly lastPromptKey?: string | undefined;
}

export interface CreateTaskStoreInput {
  readonly id?: string | undefined;
  readonly botId: string;
  readonly title: string;
  readonly source: string;
  readonly acceptanceCriteria: readonly BotTaskCriterion[];
  readonly status: BotTaskStatus;
  readonly maxRetries?: number | undefined;
  readonly now: number;
}

export interface InsertRunStoreInput {
  readonly id: string;
  readonly taskId: string;
  readonly botId: string;
  readonly attempt: number;
  readonly coreId: string;
  readonly terminalAddress: string;
  readonly spaceId?: string | undefined;
  readonly worktreePath?: string | undefined;
  readonly branch?: string | undefined;
  readonly command?: string | undefined;
  readonly startedAt: number;
}

export interface InsertDelegatedAnswerInput {
  readonly id?: string | undefined;
  readonly botId: string;
  readonly taskId: string;
  readonly taskNumber: number;
  readonly runId?: string | undefined;
  readonly question: string;
  readonly answer: string;
  readonly policyReason: string;
  readonly createdAt: number;
}

export interface BotTaskStore {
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

/** Parse persisted guardrails JSON safely, ensuring the three defaults exist when empty. */
export function parsePersistedGuardrails(rawJson: string): readonly BotGuardrailRule[] {
  try {
    const parsed = z.array(botGuardrailRuleSchema).safeParse(JSON.parse(rawJson));
    if (parsed.success && parsed.data.length > 0) return parsed.data;
  } catch {
    // Fall back to default guardrails if legacy row had empty/malformed JSON.
  }
  return createDefaultBotGuardrails();
}

export function parsePersistedAutonomyLevel(raw: unknown): BotAutonomyLevel {
  const parsed = botAutonomyLevelSchema.safeParse(raw);
  return parsed.success ? parsed.data : "routine_questions";
}

function mapRunRow(raw: unknown): BotRunRow {
  const row = runRowSchema.parse(raw);
  return {
    id: row.id,
    taskId: row.task_id,
    botId: row.bot_id,
    attempt: row.attempt,
    status: row.status,
    coreId: row.core_id,
    terminalAddress: row.terminal_address,
    ...(row.space_id !== null && { spaceId: row.space_id }),
    ...(row.worktree_path !== null && { worktreePath: row.worktree_path }),
    ...(row.branch !== null && { branch: row.branch }),
    ...(row.command !== null && { command: row.command }),
    startedAt: row.started_at,
    ...(row.finished_at !== null && { finishedAt: row.finished_at }),
    ...(row.exit_summary !== null && { exitSummary: row.exit_summary }),
    ...(row.last_prompt_key !== null && { lastPromptKey: row.last_prompt_key }),
  };
}

function mapDelegatedRow(raw: unknown): BotDelegatedAnswer {
  const row = delegatedRowSchema.parse(raw);
  return {
    id: row.id,
    botId: row.bot_id,
    taskId: row.task_id,
    taskNumber: row.task_number,
    ...(row.run_id !== null && { runId: row.run_id }),
    question: row.question,
    answer: row.answer,
    policyReason: row.policy_reason,
    corrected: row.corrected !== 0,
    ...(row.correction_text !== null && { correctionText: row.correction_text }),
    ...(row.corrected_at !== null && { correctedAt: row.corrected_at }),
    createdAt: row.created_at,
  };
}

/** Authoritative SQLite repository for `bot_tasks`, `bot_runs`, and `bot_delegated_answers`. */
export function createBotTaskStore(sqlite: SqliteStore, environmentId: string): BotTaskStore {
  function execOf(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  function mapTaskRow(raw: unknown): BotTask {
    const row = taskRowSchema.parse(raw);
    const criteria = z
      .array(botTaskCriterionSchema)
      .parse(JSON.parse(row.acceptance_criteria_json));
    const activeTerminal: BotTerminalRef | undefined =
      row.active_core_id && row.active_terminal_address
        ? {
            environmentId,
            coreId: row.active_core_id,
            address: row.active_terminal_address,
            ...(row.active_space_id !== null && { spaceId: row.active_space_id }),
          }
        : undefined;
    return {
      id: row.id,
      botId: row.bot_id,
      number: row.number,
      title: row.title,
      source: row.source,
      acceptanceCriteria: criteria,
      status: row.status,
      ...(row.waiting_reason !== null && { waitingReason: row.waiting_reason }),
      ...(activeTerminal !== undefined && { activeTerminal }),
      attemptCount: row.attempt_count,
      retryCount: row.retry_count,
      maxRetries: row.max_retries,
      ...(row.pr_url !== null && { prUrl: row.pr_url }),
      ...(row.pr_label !== null && { prLabel: row.pr_label }),
      read: row.read !== 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.completed_at !== null && { completedAt: row.completed_at }),
    };
  }

  function listTasks(botId?: string, executor?: SqliteExecutor): BotTask[] {
    const ex = execOf(executor);
    const rows =
      botId !== undefined
        ? ex.all("SELECT * FROM bot_tasks WHERE bot_id = ? ORDER BY number DESC", botId)
        : ex.all("SELECT * FROM bot_tasks ORDER BY updated_at DESC, number DESC");
    return rows.map((row) => mapTaskRow(row));
  }

  function getTask(taskId: string, executor?: SqliteExecutor): BotTask | undefined {
    const row = execOf(executor).get("SELECT * FROM bot_tasks WHERE id = ?", taskId);
    return row ? mapTaskRow(row) : undefined;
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
    listTasks,
    getTask,
    createTask,
    updateTask,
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
