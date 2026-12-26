import { z } from "zod";

/** Who answers what an agent asks: the Bot where it can, or always the owner. */
export const BOT_AUTONOMY_LEVELS = ["answer_for_me", "ask_everything"] as const;

export type BotAutonomyLevel = (typeof BOT_AUTONOMY_LEVELS)[number];

export const botAutonomyLevelSchema: z.ZodType<BotAutonomyLevel> = z.enum(BOT_AUTONOMY_LEVELS);

/** Reads the level of a Bot. An older Sigo on the computer had two levels at which the Bot answers. */
export const storedBotAutonomyLevelSchema: z.ZodType<BotAutonomyLevel> = z.union([
  z.enum(BOT_AUTONOMY_LEVELS),
  z.enum(["routine_questions", "all_except_guardrails"]).transform(() => "answer_for_me" as const),
]);

/** Canonical IDs of the three default non-delegable Guardrails enabled on every new Bot (Decision 0052). */
export const DEFAULT_GUARDRAIL_IDS = ["merge_main", "signin_2fa", "max_run_duration"] as const;

export type DefaultGuardrailId = (typeof DEFAULT_GUARDRAIL_IDS)[number];

/** Default single-run duration ceiling (2 hours per Decision 0052 & initial SOUL.md). */
export const DEFAULT_MAX_RUN_DURATION_MS: number = 2 * 60 * 60 * 1000;

/** Guardrail rule attached to a Bot; always non-delegable regardless of AutonomyLevel. */
export interface BotGuardrailRule {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly nonDelegable: true;
  readonly maxDurationMs?: number | undefined;
  readonly pattern?: string | undefined;
}

export const botGuardrailRuleSchema: z.ZodType<BotGuardrailRule> = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(160),
  description: z.string().min(1).max(400),
  enabled: z.boolean(),
  nonDelegable: z.literal(true),
  maxDurationMs: z.number().int().positive().optional(),
  pattern: z.string().min(1).max(256).optional(),
});

/** Build a fresh copy of the three default non-delegable guardrails enabled on new Bots. */
export function createDefaultBotGuardrails(): readonly BotGuardrailRule[] {
  return [
    {
      id: "merge_main",
      label: "No unapproved merge to main branch",
      description: "Merging or pushing directly to the main branch requires explicit approval.",
      enabled: true,
      nonDelegable: true,
    },
    {
      id: "signin_2fa",
      label: "Pause on sign-in or 2FA prompt",
      description: "Authentication, OAuth, password, and 2FA prompts always pause for you.",
      enabled: true,
      nonDelegable: true,
    },
    {
      id: "max_run_duration",
      label: "Maximum single-session duration",
      description: "Pause and ask before continuing past the single-session duration limit.",
      enabled: true,
      nonDelegable: true,
      maxDurationMs: DEFAULT_MAX_RUN_DURATION_MS,
    },
  ];
}

/** Terminal reference targeting a Bot-managed coding terminal for `"Open terminal"`. */
export interface BotTerminalRef {
  readonly environmentId: string;
  readonly coreId: string;
  readonly address: string;
  readonly spaceId?: string | undefined;
}

export const botTerminalRefSchema: z.ZodType<BotTerminalRef> = z.object({
  environmentId: z.string().min(1).max(128),
  coreId: z.string().min(1).max(128),
  address: z.string().min(1).max(128),
  spaceId: z.string().min(1).max(128).optional(),
});

/** Lifecycle statuses for a user-visible BotTask (Decision 0049). */
export const BOT_TASK_STATUSES = [
  "planned",
  "in_progress",
  "waiting",
  "needs_you",
  "done",
  "failed",
  "canceled",
] as const;

export type BotTaskStatus = (typeof BOT_TASK_STATUSES)[number];

export const botTaskStatusSchema: z.ZodType<BotTaskStatus> = z.enum(BOT_TASK_STATUSES);

export const BOT_TASK_WAITING_REASONS = [
  "ci",
  "review",
  "local_release",
  "quota",
  "other",
] as const;

export type BotTaskWaitingReason = (typeof BOT_TASK_WAITING_REASONS)[number];

export const botTaskWaitingReasonSchema: z.ZodType<BotTaskWaitingReason> =
  z.enum(BOT_TASK_WAITING_REASONS);

export interface BotTaskCriterion {
  readonly id: string;
  readonly text: string;
  readonly status: "pending" | "verified" | "failed";
  readonly note?: string | undefined;
}

export const botTaskCriterionSchema: z.ZodType<BotTaskCriterion> = z.object({
  id: z.string().min(1).max(64),
  text: z.string().min(1).max(400),
  status: z.enum(["pending", "verified", "failed"]),
  note: z.string().max(160).optional(),
});

/**
 * Internal execution record linking a BotTask to a herdr-core terminal/worktree.
 * Never expose the internal term "Run" in user-facing UI copy.
 */
export interface BotRunRecord {
  readonly id: string;
  readonly taskId: string;
  readonly botId: string;
  readonly attempt: number;
  readonly status: "running" | "blocked" | "succeeded" | "failed" | "canceled";
  readonly coreId: string;
  readonly terminalAddress: string;
  readonly spaceId?: string | undefined;
  readonly worktreePath?: string | undefined;
  readonly branch?: string | undefined;
  readonly command?: string | undefined;
  readonly startedAt: number;
  readonly finishedAt?: number | undefined;
  readonly exitSummary?: string | undefined;
}

export const botRunRecordSchema: z.ZodType<BotRunRecord> = z.object({
  id: z.string().min(1).max(128),
  taskId: z.string().min(1).max(128),
  botId: z.string().min(1).max(64),
  attempt: z.number().int().positive(),
  status: z.enum(["running", "blocked", "succeeded", "failed", "canceled"]),
  coreId: z.string().min(1).max(128),
  terminalAddress: z.string().min(1).max(128),
  spaceId: z.string().min(1).max(128).optional(),
  worktreePath: z.string().max(4096).optional(),
  branch: z.string().max(255).optional(),
  command: z.string().max(1000).optional(),
  startedAt: z.number().int(),
  finishedAt: z.number().int().optional(),
  exitSummary: z.string().max(1000).optional(),
});

/** Numbered BotTask (`#1`, `#2`, ...) surfaced in Bot home, Inbox, and Decision cards. */
export interface BotTask {
  readonly id: string;
  readonly botId: string;
  readonly number: number;
  readonly title: string;
  readonly source: string;
  readonly acceptanceCriteria: readonly BotTaskCriterion[];
  readonly status: BotTaskStatus;
  readonly waitingReason?: BotTaskWaitingReason | undefined;
  readonly activeTerminal?: BotTerminalRef | undefined;
  readonly attemptCount: number;
  readonly retryCount: number;
  readonly maxRetries: number;
  readonly prUrl?: string | undefined;
  readonly prLabel?: string | undefined;
  readonly read: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly completedAt?: number | undefined;
}

export const botTaskSchema: z.ZodType<BotTask> = z.object({
  id: z.string().min(1).max(128),
  botId: z.string().min(1).max(64),
  number: z.number().int().positive(),
  title: z.string().min(1).max(200),
  source: z.string().min(1).max(80),
  acceptanceCriteria: z.array(botTaskCriterionSchema),
  status: botTaskStatusSchema,
  waitingReason: botTaskWaitingReasonSchema.optional(),
  activeTerminal: botTerminalRefSchema.optional(),
  attemptCount: z.number().int().nonnegative(),
  retryCount: z.number().int().nonnegative(),
  maxRetries: z.number().int().nonnegative(),
  prUrl: z.string().max(2048).optional(),
  prLabel: z.string().max(120).optional(),
  read: z.boolean(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  completedAt: z.number().int().optional(),
});

/** Logged delegated answer given by a Bot to an attached terminal question, with human `Correct` override. */
export interface BotDelegatedAnswer {
  readonly id: string;
  readonly botId: string;
  readonly taskId: string;
  readonly taskNumber: number;
  readonly runId?: string | undefined;
  readonly question: string;
  readonly answer: string;
  readonly policyReason: string;
  readonly corrected: boolean;
  readonly correctionText?: string | undefined;
  readonly correctedAt?: number | undefined;
  readonly createdAt: number;
}

export const botDelegatedAnswerSchema: z.ZodType<BotDelegatedAnswer> = z.object({
  id: z.string().min(1).max(128),
  botId: z.string().min(1).max(64),
  taskId: z.string().min(1).max(128),
  taskNumber: z.number().int().positive(),
  runId: z.string().min(1).max(128).optional(),
  question: z.string().min(1).max(2000),
  answer: z.string().min(1).max(2000),
  policyReason: z.string().min(1).max(400),
  corrected: z.boolean(),
  correctionText: z.string().max(2000).optional(),
  correctedAt: z.number().int().optional(),
  createdAt: z.number().int(),
});
