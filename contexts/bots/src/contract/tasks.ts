import { z } from "zod";

import type { BotAvatar } from "./presets.ts";

/** Autonomy level governing which Run questions a Bot may answer automatically via DelegatedAnswer. */
export const BOT_AUTONOMY_LEVELS = [
  "ask_everything",
  "routine_questions",
  "all_except_guardrails",
] as const;

export type BotAutonomyLevel = (typeof BOT_AUTONOMY_LEVELS)[number];

export const botAutonomyLevelSchema: z.ZodType<BotAutonomyLevel> = z.enum(BOT_AUTONOMY_LEVELS);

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

// ---- DecisionCard Wire Shapes (backed by @sigo/decision-protocol) ----

export const BOT_DECISION_KINDS = [
  "question",
  "guardrail",
  "delivery",
  "error",
  "setting",
] as const;

export type BotDecisionKind = (typeof BOT_DECISION_KINDS)[number];

export const botDecisionKindSchema: z.ZodType<BotDecisionKind> = z.enum(BOT_DECISION_KINDS);

export const BOT_DECISION_STATUSES = ["pending", "answered", "expired", "superseded"] as const;
export type BotDecisionStatus = (typeof BOT_DECISION_STATUSES)[number];
export const botDecisionStatusSchema: z.ZodType<BotDecisionStatus> = z.enum(BOT_DECISION_STATUSES);

export interface QuestionDecisionOption {
  readonly key: string;
  readonly label: string;
}

export const questionDecisionOptionSchema: z.ZodType<QuestionDecisionOption> = z.object({
  key: z.string().min(1).max(8),
  label: z.string().min(1).max(240),
});

export interface QuestionDecisionPayload {
  readonly taskId?: string | undefined;
  readonly taskNumber?: number | undefined;
  readonly title: string;
  readonly prompt: string;
  readonly options: readonly QuestionDecisionOption[];
  readonly allowFreeText?: boolean | undefined;
  readonly terminalRef?: BotTerminalRef | undefined;
  readonly runId?: string | undefined;
}

export const questionDecisionPayloadSchema: z.ZodType<QuestionDecisionPayload> = z.object({
  taskId: z.string().min(1).max(128).optional(),
  taskNumber: z.number().int().positive().optional(),
  title: z.string().min(1).max(200),
  prompt: z.string().min(1).max(2000),
  options: z.array(questionDecisionOptionSchema).min(1).max(3),
  allowFreeText: z.boolean().optional(),
  terminalRef: botTerminalRefSchema.optional(),
  runId: z.string().min(1).max(128).optional(),
});

export type QuestionDecisionAnswer =
  | { readonly kind: "option"; readonly optionKey: string; readonly label: string }
  | { readonly kind: "text"; readonly text: string };

export const questionDecisionAnswerSchema: z.ZodType<QuestionDecisionAnswer> = z.discriminatedUnion(
  "kind",
  [
    z.object({
      kind: z.literal("option"),
      optionKey: z.string().min(1).max(8),
      label: z.string().min(1).max(240),
    }),
    z.object({
      kind: z.literal("text"),
      text: z.string().trim().min(1).max(4000),
    }),
  ],
);

export interface GuardrailDecisionPayload {
  readonly taskId?: string | undefined;
  readonly taskNumber?: number | undefined;
  readonly title: string;
  readonly ruleId: string;
  readonly ruleLabel: string;
  readonly actionCommand: string;
  readonly detail?: string | undefined;
  readonly terminalRef?: BotTerminalRef | undefined;
  readonly runId?: string | undefined;
  readonly signalKey?: string | undefined;
  readonly toolName?: string | undefined;
}

export const guardrailDecisionPayloadSchema: z.ZodType<GuardrailDecisionPayload> = z.object({
  taskId: z.string().min(1).max(128).optional(),
  taskNumber: z.number().int().positive().optional(),
  title: z.string().min(1).max(200),
  ruleId: z.string().min(1).max(64),
  ruleLabel: z.string().min(1).max(240),
  actionCommand: z.string().min(1).max(2000),
  detail: z.string().max(400).optional(),
  terminalRef: botTerminalRefSchema.optional(),
  runId: z.string().min(1).max(128).optional(),
  signalKey: z.string().min(1).max(256).optional(),
  toolName: z.string().min(1).max(128).optional(),
});

export type GuardrailDecisionAnswer =
  | { readonly decision: "approve" }
  | { readonly decision: "reject"; readonly note?: string | undefined };

export const guardrailDecisionAnswerSchema: z.ZodType<GuardrailDecisionAnswer> =
  z.discriminatedUnion("decision", [
    z.object({ decision: z.literal("approve") }),
    z.object({
      decision: z.literal("reject"),
      note: z.string().trim().max(2000).optional(),
    }),
  ]);

/**
 * Why an `Error` card opened (decision 0122): `task` = a task Run gave up; `model` = the Bot model failed
 * mid-turn (exit, no first reply in time, or no output for too long); `interrupted` = the turn was cut off by a
 * Host daemon or computer restart. Absent means `task`.
 */
export const ERROR_DECISION_CAUSES = ["task", "model", "interrupted"] as const;
export type ErrorDecisionCause = (typeof ERROR_DECISION_CAUSES)[number];

/** Machine-readable reason a Bot turn failed, shown as the card's cause sentence and recorded in the turn log. */
export const BOT_TURN_FAILURE_CODES = [
  "process_exit",
  "first_event_timeout",
  "idle_timeout",
  "model_access",
  "model_error",
  "limit_reached",
  "interrupted",
] as const;
export type BotTurnFailureCode = (typeof BOT_TURN_FAILURE_CODES)[number];

export interface ErrorDecisionPayload {
  readonly taskId?: string | undefined;
  readonly taskNumber?: number | undefined;
  readonly title: string;
  readonly summary: string;
  readonly meta?: string | undefined;
  readonly tried: readonly string[];
  readonly logRef?: string | undefined;
  readonly terminalRef?: BotTerminalRef | undefined;
  readonly runId?: string | undefined;
  readonly cause?: ErrorDecisionCause | undefined;
  /** Bot turn that ended without an answer (`model` / `interrupted` causes). */
  readonly turnId?: string | undefined;
  /** `user_message` item Retry sends again. */
  readonly retryItemId?: string | undefined;
  /** Unanswered message text, quoted on `interrupted` cards. */
  readonly quote?: string | undefined;
  readonly failureCode?: BotTurnFailureCode | undefined;
  /** Agent name shown above the last output (for example `codex`). */
  readonly agentLabel?: string | undefined;
  /** Last lines the agent printed before the turn ended. */
  readonly outputTail?: readonly string[] | undefined;
}

export const errorDecisionPayloadSchema: z.ZodType<ErrorDecisionPayload> = z.object({
  taskId: z.string().min(1).max(128).optional(),
  taskNumber: z.number().int().positive().optional(),
  title: z.string().min(1).max(200),
  summary: z.string().min(1).max(2000),
  meta: z.string().max(120).optional(),
  tried: z.array(z.string().min(1).max(400)).max(10),
  logRef: z.string().max(400).optional(),
  terminalRef: botTerminalRefSchema.optional(),
  runId: z.string().min(1).max(128).optional(),
  cause: z.enum(ERROR_DECISION_CAUSES).optional(),
  turnId: z.string().min(1).max(128).optional(),
  retryItemId: z.string().min(1).max(128).optional(),
  quote: z.string().max(4000).optional(),
  failureCode: z.enum(BOT_TURN_FAILURE_CODES).optional(),
  agentLabel: z.string().min(1).max(80).optional(),
  outputTail: z.array(z.string().max(400)).max(20).optional(),
});

export type ErrorDecisionAnswer =
  | { readonly decision: "retry_direction"; readonly instruction: string }
  | { readonly decision: "cancel_task" }
  | { readonly decision: "retry" }
  | { readonly decision: "dismiss" };

export const errorDecisionAnswerSchema: z.ZodType<ErrorDecisionAnswer> = z.discriminatedUnion(
  "decision",
  [
    z.object({
      decision: z.literal("retry_direction"),
      instruction: z.string().trim().min(1).max(4000),
    }),
    z.object({ decision: z.literal("cancel_task") }),
    z.object({ decision: z.literal("retry") }),
    z.object({ decision: z.literal("dismiss") }),
  ],
);

/** True for `Error` cards about a Bot turn (model failure or interrupted), not a task Run. */
export function isTurnErrorCard(card: BotDecisionCardView): boolean {
  return (
    card.kind === "error" &&
    (card.payload.cause === "model" || card.payload.cause === "interrupted")
  );
}

/** Delivery payload rendered on the `Delivery` `DecisionCard` (SIGO-373, Decision 0050). */
export interface DeliveryDecisionPayload {
  readonly proofId?: string | undefined;
  readonly taskId?: string | undefined;
  readonly taskNumber?: number | undefined;
  readonly runId?: string | undefined;
  readonly title: string;
  readonly elapsedLabel?: string | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly summary: readonly string[];
  readonly criteria: readonly BotTaskCriterion[];
  readonly checks: readonly string[];
  readonly media?:
    | readonly {
        readonly id: string;
        readonly kind: "screenshot" | "recording";
        readonly label: string;
        readonly mimeType: string;
        readonly durationLabel?: string | undefined;
        readonly dataUrl?: string | undefined;
        readonly assetPath?: string | undefined;
      }[]
    | undefined;
  readonly previewState?: "ready" | "unavailable" | "asleep" | undefined;
  readonly previewTitle?: string | undefined;
  readonly previewNote?: string | undefined;
  readonly previewUrl?: string | undefined;
  readonly files?:
    | readonly {
        readonly path: string;
        readonly add: number;
        readonly del: number;
        readonly status?:
          | "modified"
          | "added"
          | "deleted"
          | "renamed"
          | "binary"
          | "oversized"
          | undefined;
        readonly binary?: boolean | undefined;
        readonly oversized?: boolean | undefined;
      }[]
    | undefined;
  readonly totalFiles?: number | undefined;
  readonly prUrl?: string | undefined;
  readonly prLabel?: string | undefined;
  readonly terminalRef?: BotTerminalRef | undefined;
}

export const deliveryDecisionPayloadSchema: z.ZodType<DeliveryDecisionPayload> = z.object({
  proofId: z.string().min(1).max(128).optional(),
  taskId: z.string().min(1).max(128).optional(),
  taskNumber: z.number().int().positive().optional(),
  runId: z.string().min(1).max(128).optional(),
  title: z.string().min(1).max(200),
  elapsedLabel: z.string().max(80).optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  summary: z.array(z.string().min(1).max(400)).max(10),
  criteria: z.array(botTaskCriterionSchema).max(20),
  checks: z.array(z.string().min(1).max(160)).max(12),
  media: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        kind: z.enum(["screenshot", "recording"]),
        label: z.string().min(1).max(160),
        mimeType: z.string().min(1).max(120),
        durationLabel: z.string().max(40).optional(),
        dataUrl: z.string().max(1_500_000).optional(),
        assetPath: z.string().max(512).optional(),
      }),
    )
    .max(12)
    .optional(),
  previewState: z.enum(["ready", "unavailable", "asleep"]).optional(),
  previewTitle: z.string().max(160).optional(),
  previewNote: z.string().max(400).optional(),
  previewUrl: z.string().max(2048).optional(),
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(512),
        add: z.number().int().nonnegative(),
        del: z.number().int().nonnegative(),
        status: z
          .enum(["modified", "added", "deleted", "renamed", "binary", "oversized"])
          .optional(),
        binary: z.boolean().optional(),
        oversized: z.boolean().optional(),
      }),
    )
    .max(20)
    .optional(),
  totalFiles: z.number().int().nonnegative().optional(),
  prUrl: z.string().max(2048).optional(),
  prLabel: z.string().max(120).optional(),
  terminalRef: botTerminalRefSchema.optional(),
});

export type DeliveryDecisionAnswer =
  | { readonly decision: "approve_merge" }
  | { readonly decision: "request_changes"; readonly note: string };

export const deliveryDecisionAnswerSchema: z.ZodType<DeliveryDecisionAnswer> = z.discriminatedUnion(
  "decision",
  [
    z.object({ decision: z.literal("approve_merge") }),
    z.object({
      decision: z.literal("request_changes"),
      note: z.string().trim().min(1).max(4000),
    }),
  ],
);

/** Extensible SettingsCard payload schema reserved for Stage 4/5 onboarding & connectors (SIGO-376/377). */
export interface SettingDecisionPayload {
  readonly title: string;
  readonly prompt: string;
  readonly settingKind: "repo" | "connect" | "automation" | "migrate";
  readonly primaryLabel: string;
  readonly secondaryLabel?: string | undefined;
  readonly details?: Record<string, unknown> | undefined;
}

export const settingDecisionPayloadSchema: z.ZodType<SettingDecisionPayload> = z.object({
  title: z.string().min(1).max(200),
  prompt: z.string().min(1).max(2000),
  settingKind: z.enum(["repo", "connect", "automation", "migrate"]),
  primaryLabel: z.string().min(1).max(80),
  secondaryLabel: z.string().min(1).max(80).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type SettingDecisionAnswer =
  | { readonly decision: "confirm"; readonly selection?: Record<string, unknown> | undefined }
  | { readonly decision: "later" };

export const settingDecisionAnswerSchema: z.ZodType<SettingDecisionAnswer> = z.discriminatedUnion(
  "decision",
  [
    z.object({
      decision: z.literal("confirm"),
      selection: z.record(z.string(), z.unknown()).optional(),
    }),
    z.object({ decision: z.literal("later") }),
  ],
);

export type BotDecisionAnswer =
  | QuestionDecisionAnswer
  | GuardrailDecisionAnswer
  | ErrorDecisionAnswer
  | DeliveryDecisionAnswer
  | SettingDecisionAnswer;

export type BotDecisionCardView =
  | {
      readonly id: string;
      readonly botId: string;
      readonly taskId?: string | undefined;
      readonly taskNumber?: number | undefined;
      readonly kind: "question";
      readonly status: BotDecisionStatus;
      readonly version: number;
      readonly payload: QuestionDecisionPayload;
      readonly answer?: QuestionDecisionAnswer | undefined;
      readonly answeredBy?: string | undefined;
      readonly staleReason?: string | undefined;
      readonly createdAt: number;
      readonly updatedAt: number;
      readonly expiresAt?: number | undefined;
      readonly settledAt?: number | undefined;
    }
  | {
      readonly id: string;
      readonly botId: string;
      readonly taskId?: string | undefined;
      readonly taskNumber?: number | undefined;
      readonly kind: "guardrail";
      readonly status: BotDecisionStatus;
      readonly version: number;
      readonly payload: GuardrailDecisionPayload;
      readonly answer?: GuardrailDecisionAnswer | undefined;
      readonly answeredBy?: string | undefined;
      readonly staleReason?: string | undefined;
      readonly createdAt: number;
      readonly updatedAt: number;
      readonly expiresAt?: number | undefined;
      readonly settledAt?: number | undefined;
    }
  | {
      readonly id: string;
      readonly botId: string;
      readonly taskId?: string | undefined;
      readonly taskNumber?: number | undefined;
      readonly kind: "error";
      readonly status: BotDecisionStatus;
      readonly version: number;
      readonly payload: ErrorDecisionPayload;
      readonly answer?: ErrorDecisionAnswer | undefined;
      readonly answeredBy?: string | undefined;
      readonly staleReason?: string | undefined;
      readonly createdAt: number;
      readonly updatedAt: number;
      readonly expiresAt?: number | undefined;
      readonly settledAt?: number | undefined;
    }
  | {
      readonly id: string;
      readonly botId: string;
      readonly taskId?: string | undefined;
      readonly taskNumber?: number | undefined;
      readonly kind: "delivery";
      readonly status: BotDecisionStatus;
      readonly version: number;
      readonly payload: DeliveryDecisionPayload;
      readonly answer?: DeliveryDecisionAnswer | undefined;
      readonly answeredBy?: string | undefined;
      readonly staleReason?: string | undefined;
      readonly createdAt: number;
      readonly updatedAt: number;
      readonly expiresAt?: number | undefined;
      readonly settledAt?: number | undefined;
    }
  | {
      readonly id: string;
      readonly botId: string;
      readonly taskId?: string | undefined;
      readonly taskNumber?: number | undefined;
      readonly kind: "setting";
      readonly status: BotDecisionStatus;
      readonly version: number;
      readonly payload: SettingDecisionPayload;
      readonly answer?: SettingDecisionAnswer | undefined;
      readonly answeredBy?: string | undefined;
      readonly staleReason?: string | undefined;
      readonly createdAt: number;
      readonly updatedAt: number;
      readonly expiresAt?: number | undefined;
      readonly settledAt?: number | undefined;
    };

const decisionCardBaseFields = {
  id: z.string().min(1).max(128),
  botId: z.string().min(1).max(64),
  taskId: z.string().min(1).max(128).optional(),
  taskNumber: z.number().int().positive().optional(),
  status: botDecisionStatusSchema,
  version: z.number().int().positive(),
  answeredBy: z.string().max(160).optional(),
  staleReason: z.string().max(400).optional(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  expiresAt: z.number().int().optional(),
  settledAt: z.number().int().optional(),
};

export const botDecisionCardViewSchema: z.ZodType<BotDecisionCardView> = z.discriminatedUnion(
  "kind",
  [
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("question"),
      payload: questionDecisionPayloadSchema,
      answer: questionDecisionAnswerSchema.optional(),
    }),
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("guardrail"),
      payload: guardrailDecisionPayloadSchema,
      answer: guardrailDecisionAnswerSchema.optional(),
    }),
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("error"),
      payload: errorDecisionPayloadSchema,
      answer: errorDecisionAnswerSchema.optional(),
    }),
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("delivery"),
      payload: deliveryDecisionPayloadSchema,
      answer: deliveryDecisionAnswerSchema.optional(),
    }),
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("setting"),
      payload: settingDecisionPayloadSchema,
      answer: settingDecisionAnswerSchema.optional(),
    }),
  ],
);

// ---- Inbox Projection Types & Pure Helpers (Decision 0049) ----

export type BotInboxGroup = "attention" | "active" | "done";

export interface BotTaskInboxEntry {
  readonly kind: "bot_task";
  readonly environmentId: string;
  readonly botId: string;
  readonly botName: string;
  readonly botAvatar: BotAvatar;
  readonly taskId: string;
  readonly taskNumber: number;
  readonly title: string;
  readonly status: BotTaskStatus;
  readonly waitingReason?: BotTaskWaitingReason | undefined;
  readonly inboxGroup: BotInboxGroup;
  readonly unread: boolean;
  readonly since: number;
  readonly updatedAt: number;
  readonly pendingCard?: BotDecisionCardView | undefined;
  readonly terminalRef?: BotTerminalRef | undefined;
}

export const botTaskInboxEntrySchema: z.ZodType<BotTaskInboxEntry> = z.object({
  kind: z.literal("bot_task"),
  environmentId: z.string().min(1).max(128),
  botId: z.string().min(1).max(64),
  botName: z.string().min(1).max(80),
  botAvatar: z.object({
    seed: z.number().int().min(1).max(9999),
    tone: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  }),
  taskId: z.string().min(1).max(128),
  taskNumber: z.number().int().positive(),
  title: z.string().min(1).max(200),
  status: botTaskStatusSchema,
  waitingReason: botTaskWaitingReasonSchema.optional(),
  inboxGroup: z.enum(["attention", "active", "done"]),
  unread: z.boolean(),
  since: z.number().int(),
  updatedAt: z.number().int(),
  pendingCard: botDecisionCardViewSchema.optional(),
  terminalRef: botTerminalRefSchema.optional(),
});

/**
 * Map a BotTask status into its Inbox group per Decision 0049:
 * - `needs_you` -> `"attention"` (`Needs you`)
 * - `in_progress` | `waiting` -> `"active"` (`In progress`)
 * - unread `done` -> `"done"` (`Done`)
 * - `planned`, `canceled`, `failed` (without active escalation), read `done` -> omitted (`null`)
 */
export function botTaskInboxGroup(task: Pick<BotTask, "status" | "read">): BotInboxGroup | null {
  switch (task.status) {
    case "needs_you":
      return "attention";
    case "in_progress":
    case "waiting":
      return "active";
    case "done":
      return task.read ? null : "done";
    case "planned":
    case "canceled":
    case "failed":
      return null;
  }
}

const INBOX_GROUP_ORDER: Readonly<Record<BotInboxGroup, number>> = {
  attention: 0,
  active: 1,
  done: 2,
};

/**
 * Project active BotTasks into single-row Inbox entries in canonical group order
 * (`Needs you`, `In progress` including `Waiting`, unread `Done`), never listing child Runs.
 */
export function projectBotTasksToInbox(
  bots: readonly {
    readonly id: string;
    readonly environmentId: string;
    readonly name: string;
    readonly avatar: BotAvatar;
  }[],
  tasks: readonly BotTask[],
  pendingCards: readonly BotDecisionCardView[],
): BotTaskInboxEntry[] {
  const botById = new Map(bots.map((bot) => [bot.id, bot]));
  const cardByTaskId = new Map<string, BotDecisionCardView>();
  for (const card of pendingCards) {
    if (card.status === "pending" && card.taskId && !cardByTaskId.has(card.taskId)) {
      cardByTaskId.set(card.taskId, card);
    }
  }

  const entries: BotTaskInboxEntry[] = [];
  for (const task of tasks) {
    const group = botTaskInboxGroup(task);
    if (!group) continue;
    const bot = botById.get(task.botId);
    if (!bot) continue;
    const pendingCard = cardByTaskId.get(task.id);
    entries.push({
      kind: "bot_task",
      environmentId: bot.environmentId,
      botId: bot.id,
      botName: bot.name,
      botAvatar: bot.avatar,
      taskId: task.id,
      taskNumber: task.number,
      title: task.title,
      status: task.status,
      ...(task.waitingReason !== undefined && { waitingReason: task.waitingReason }),
      inboxGroup: group,
      unread: !task.read || group === "attention",
      since: pendingCard?.createdAt ?? task.updatedAt,
      updatedAt: task.updatedAt,
      ...(pendingCard !== undefined && { pendingCard }),
      ...(task.activeTerminal !== undefined && { terminalRef: task.activeTerminal }),
    });
  }

  entries.sort((a, b) => {
    const groupDiff = INBOX_GROUP_ORDER[a.inboxGroup] - INBOX_GROUP_ORDER[b.inboxGroup];
    if (groupDiff !== 0) return groupDiff;
    return b.updatedAt - a.updatedAt || b.taskNumber - a.taskNumber;
  });
  return entries;
}

/** Group tasks for the right-hand Bot Home `Tasks` tab per Decision 0051. */
export interface BotHomeTaskGroups {
  readonly needsYou: readonly BotTask[];
  readonly inProgress: readonly BotTask[];
  readonly planned: readonly BotTask[];
  readonly done: readonly BotTask[];
}

export function groupBotTasksForHome(tasks: readonly BotTask[]): BotHomeTaskGroups {
  const needsYou: BotTask[] = [];
  const inProgress: BotTask[] = [];
  const planned: BotTask[] = [];
  const done: BotTask[] = [];
  for (const task of tasks) {
    switch (task.status) {
      case "needs_you":
        needsYou.push(task);
        break;
      case "in_progress":
      case "waiting":
        inProgress.push(task);
        break;
      case "planned":
        planned.push(task);
        break;
      case "done":
        done.push(task);
        break;
      case "failed":
      case "canceled":
        break;
    }
  }
  return { needsYou, inProgress, planned, done };
}

/** Format a single-line collapsed summary for a settled DecisionCard (Decision 0050). */
export function formatDecisionResolvedLine(
  card: BotDecisionCardView,
  currentDeviceLabel?: string,
): { readonly text: string; readonly elsewhere: boolean } {
  const actor = card.answeredBy?.trim();
  const elsewhere = Boolean(
    actor &&
    actor !== "You" &&
    currentDeviceLabel !== undefined &&
    actor.toLowerCase() !== currentDeviceLabel.trim().toLowerCase(),
  );
  const onDevice = elsewhere && actor ? ` on ${actor}` : "";

  switch (card.kind) {
    case "question": {
      const reply =
        card.answer?.kind === "option"
          ? card.answer.label
          : card.answer?.kind === "text"
            ? card.answer.text
            : "";
      if (elsewhere && actor) {
        return { text: reply ? `Replied on ${actor}: ${reply}` : `Replied on ${actor}`, elsewhere };
      }
      return { text: reply ? `You replied: ${reply}` : "You replied", elsewhere: false };
    }
    case "guardrail": {
      if (card.answer?.decision === "reject") {
        const note = card.answer.note?.trim();
        if (elsewhere && actor) {
          return {
            text: note ? `Declined on ${actor}: ${note}` : `Declined on ${actor}`,
            elsewhere,
          };
        }
        return { text: note ? `You declined: ${note}` : "You declined", elsewhere: false };
      }
      return {
        text: elsewhere ? `Approved${onDevice}` : `You approved ${card.payload.title}`,
        elsewhere,
      };
    }
    case "delivery": {
      if (card.answer?.decision === "request_changes") {
        const note = card.answer.note.trim();
        if (elsewhere && actor) {
          return {
            text: note ? `Requested changes on ${actor}: ${note}` : `Requested changes on ${actor}`,
            elsewhere,
          };
        }
        return {
          text: note ? `You requested changes: ${note}` : "You requested changes",
          elsewhere: false,
        };
      }
      const prSuffix = card.payload.prLabel ? ` · ${card.payload.prLabel} merged to main` : "";
      return {
        text: elsewhere ? `Approved the merge${onDevice}` : `You approved the merge${prSuffix}`,
        elsewhere,
      };
    }
    case "error": {
      if (card.answer?.decision === "retry") {
        return {
          text: elsewhere && actor ? `Retried on ${actor}` : "You retried the message",
          elsewhere,
        };
      }
      if (card.answer?.decision === "dismiss") {
        return {
          text: elsewhere && actor ? `Dismissed on ${actor}` : "You dismissed it",
          elsewhere,
        };
      }
      if (card.answer?.decision === "cancel_task") {
        return {
          text: elsewhere ? `Canceled the task${onDevice}` : "You canceled the task",
          elsewhere,
        };
      }
      return {
        text: elsewhere ? `Sent new direction${onDevice}` : "You sent a new direction",
        elsewhere,
      };
    }
    case "setting": {
      if (card.answer?.decision === "later") {
        return { text: elsewhere ? `Deferred${onDevice}` : "Deferred for later", elsewhere };
      }
      return {
        text: elsewhere ? `Updated setting${onDevice}` : `Applied ${card.payload.title}`,
        elsewhere,
      };
    }
  }
}

/** Human-readable waiting tag for the Bot Home `Tasks` list. */
export function formatTaskWaitingTag(reason?: BotTaskWaitingReason): string {
  switch (reason) {
    case "ci":
      return "Waiting CI";
    case "review":
      return "Waiting review";
    case "local_release":
      return "Waiting local";
    case "quota":
      return "Waiting quota";
    default:
      return "Waiting";
  }
}
