import { QUICK_REPLY_SEQUENCE_KEYS, type QuickReplySequenceKey } from "@sigo/terminals/contract";
import { z } from "zod";

import {
  botTaskCriterionSchema,
  botTerminalRefSchema,
  type BotTaskCriterion,
  type BotTerminalRef,
} from "./task-schemas.ts";

// ---- DecisionCard Wire Shapes ----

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

/** What a Run's terminal is pressed with to answer (decision 0141), one key at a time. */
const runKeysSchema = z.array(z.enum(QUICK_REPLY_SEQUENCE_KEYS)).min(1).max(4);

export interface QuestionDecisionOption {
  readonly key: string;
  readonly label: string;
  /** Under the label, as the agent's question tool words it. */
  readonly description?: string | undefined;
  /** What is pressed to pick it, as the agent's adapter says (decision 0141); absent, `key` alone. */
  readonly keys?: readonly QuickReplySequenceKey[] | undefined;
  /** The agent's own `Other`: picking it is how a typed reply is given, not an answer by itself. */
  readonly typed?: boolean | undefined;
}

export const questionDecisionOptionSchema: z.ZodType<QuestionDecisionOption> = z.object({
  key: z.string().min(1).max(8),
  label: z.string().min(1).max(240),
  description: z.string().min(1).max(400).optional(),
  keys: runKeysSchema.optional(),
  typed: z.boolean().optional(),
});

/** One of several questions the agent asked together (decision 0141); `multiple`: it takes several answers. */
export interface QuestionDecisionQuestion {
  readonly header?: string | undefined;
  readonly question: string;
  readonly options: readonly QuestionDecisionOption[];
  readonly multiple?: boolean | undefined;
}

const questionDecisionQuestionSchema: z.ZodType<QuestionDecisionQuestion> = z.object({
  header: z.string().min(1).max(60).optional(),
  question: z.string().min(1).max(2000),
  options: z.array(questionDecisionOptionSchema).min(1).max(10),
  multiple: z.boolean().optional(),
});

export interface QuestionDecisionPayload {
  readonly taskId?: string | undefined;
  readonly taskNumber?: number | undefined;
  readonly title: string;
  readonly prompt: string;
  /** The question tool's short header. */
  readonly header?: string | undefined;
  /** The agent's own options; empty when it named none, and only a typed reply is offered. */
  readonly options: readonly QuestionDecisionOption[];
  readonly allowFreeText?: boolean | undefined;
  /** Several questions answered together, each picked in turn then sent at once (decision 0141). */
  readonly questions?: readonly QuestionDecisionQuestion[] | undefined;
  /** Keys around several questions' picks: before the first, after a multiple choice's, after the last. */
  readonly start?: readonly QuickReplySequenceKey[] | undefined;
  readonly next?: readonly QuickReplySequenceKey[] | undefined;
  readonly submit?: readonly QuickReplySequenceKey[] | undefined;
  readonly terminalRef?: BotTerminalRef | undefined;
  readonly runId?: string | undefined;
}

export const questionDecisionPayloadSchema: z.ZodType<QuestionDecisionPayload> = z.object({
  taskId: z.string().min(1).max(128).optional(),
  taskNumber: z.number().int().positive().optional(),
  title: z.string().min(1).max(200),
  prompt: z.string().min(1).max(2000),
  header: z.string().min(1).max(60).optional(),
  options: z.array(questionDecisionOptionSchema).max(10),
  allowFreeText: z.boolean().optional(),
  questions: z.array(questionDecisionQuestionSchema).min(2).max(8).optional(),
  start: runKeysSchema.optional(),
  next: runKeysSchema.optional(),
  submit: runKeysSchema.optional(),
  terminalRef: botTerminalRefSchema.optional(),
  runId: z.string().min(1).max(128).optional(),
});

export type QuestionDecisionAnswer =
  | { readonly kind: "option"; readonly optionKey: string; readonly label: string }
  | { readonly kind: "text"; readonly text: string }
  /** Several questions' picks, each question's option keys in order (decision 0141). */
  | { readonly kind: "picks"; readonly picks: readonly (readonly string[])[] };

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
    z.object({
      kind: z.literal("picks"),
      picks: z
        .array(z.array(z.string().min(1).max(8)).max(10))
        .min(2)
        .max(8),
    }),
  ],
);

/** One value that approving uses, whole; hidden characters stand as code points. */
export interface ApprovalField {
  readonly label: string;
  readonly value: string;
}

export interface GuardrailDecisionPayload {
  readonly taskId?: string | undefined;
  readonly taskNumber?: number | undefined;
  readonly title: string;
  readonly ruleId: string;
  readonly ruleLabel: string;
  /** The action as one text, for clients that do not read `fields`; a cut text says so at its end. */
  readonly actionCommand: string;
  /** Everything that approving uses. Absent from older Host daemons and on answered cards. */
  readonly fields?: readonly ApprovalField[] | undefined;
  /** `actionCommand` is cut: the Host daemon takes an approval only with `fullTextOpened`. */
  readonly fullTextRequired?: boolean | undefined;
  readonly detail?: string | undefined;
  readonly terminalRef?: BotTerminalRef | undefined;
  readonly runId?: string | undefined;
  readonly signalKey?: string | undefined;
  readonly toolName?: string | undefined;
  /** What the Run's terminal is pressed with to approve or decline, as its agent's adapter says (decision 0141). */
  readonly approveKeys?: readonly QuickReplySequenceKey[] | undefined;
  readonly declineKeys?: readonly QuickReplySequenceKey[] | undefined;
}

export const guardrailDecisionPayloadSchema: z.ZodType<GuardrailDecisionPayload> = z.object({
  taskId: z.string().min(1).max(128).optional(),
  taskNumber: z.number().int().positive().optional(),
  title: z.string().min(1).max(200),
  ruleId: z.string().min(1).max(64),
  ruleLabel: z.string().min(1).max(240),
  actionCommand: z.string().min(1).max(2000),
  fields: z
    .array(z.object({ label: z.string().min(1).max(200), value: z.string().max(200_000) }))
    .min(1)
    .max(64)
    .optional(),
  fullTextRequired: z.boolean().optional(),
  detail: z.string().max(400).optional(),
  terminalRef: botTerminalRefSchema.optional(),
  runId: z.string().min(1).max(128).optional(),
  signalKey: z.string().min(1).max(256).optional(),
  toolName: z.string().min(1).max(128).optional(),
  approveKeys: runKeysSchema.optional(),
  declineKeys: runKeysSchema.optional(),
});

export type GuardrailDecisionAnswer =
  /** `fullTextOpened`: the device showed every field whole before it let the user approve. */
  | { readonly decision: "approve"; readonly fullTextOpened?: boolean | undefined }
  | { readonly decision: "reject"; readonly note?: string | undefined };

export const guardrailDecisionAnswerSchema: z.ZodType<GuardrailDecisionAnswer> =
  z.discriminatedUnion("decision", [
    z.object({ decision: z.literal("approve"), fullTextOpened: z.boolean().optional() }),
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
  /** Turn that Retry runs again, for a turn that no message started. */
  readonly retryTurnId?: string | undefined;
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
  retryTurnId: z.string().min(1).max(128).optional(),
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
