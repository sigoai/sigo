import type { SqliteExecutor } from "@sigo/sqlite-store";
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

export function mapRunRow(raw: unknown): BotRunRow {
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

export function mapDelegatedRow(raw: unknown): BotDelegatedAnswer {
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

export function mapTaskRow(raw: unknown, environmentId: string): BotTask {
  const row = taskRowSchema.parse(raw);
  const criteria = z.array(botTaskCriterionSchema).parse(JSON.parse(row.acceptance_criteria_json));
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
