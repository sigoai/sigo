import { z } from "zod";

import { botDeliveryProofSchema, type BotDeliveryProof } from "./delivery.ts";
import { BOT_PRESET_IDS, type BotAvatar, type BotAvatarTone, type BotPresetId } from "./presets.ts";
import {
  botAutonomyLevelSchema,
  botDecisionCardViewSchema,
  botDelegatedAnswerSchema,
  botGuardrailRuleSchema,
  botTaskCriterionSchema,
  botTaskInboxEntrySchema,
  botTaskSchema,
  botTaskStatusSchema,
  botTerminalRefSchema,
  deliveryDecisionAnswerSchema,
  errorDecisionAnswerSchema,
  guardrailDecisionAnswerSchema,
  questionDecisionAnswerSchema,
  settingDecisionAnswerSchema,
  type BotAutonomyLevel,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotDelegatedAnswer,
  type BotGuardrailRule,
  type BotTask,
  type BotTaskCriterion,
  type BotTaskInboxEntry,
  type BotTaskStatus,
  type BotTerminalRef,
} from "./tasks.ts";

/** Migration namespace for the `@sigo/bots` bounded context (ADR-0031). */
export const BOTS_NAMESPACE = "bots" as const;

/** Required SQLite table/index/trigger prefix for `@sigo/bots` in `bots.sqlite`. */
export const BOTS_TABLE_PREFIX = "bot_" as const;

/** Major version of the live and sealed Bot conversation formats. */
export const BOT_CONVERSATION_PROTOCOL_VERSION = 2 as const;
export const BOT_CONVERSATION_VERSION_MISMATCH = "bot_conversation_version_mismatch";
const requestedBotConversationVersion = z.number().int().positive().optional();

/** Host daemon HTTP API paths for the Bots vertical slice (POST-only per ADR-0014). */
export const BOT_API_PATHS: {
  readonly list: "/api/bots";
  readonly create: "/api/bots/create";
  readonly get: "/api/bots/get";
  readonly message: "/api/bots/message";
  readonly stop: "/api/bots/stop";
  readonly stream: "/api/bots/stream";
  readonly markRead: "/api/bots/mark-read";
  readonly update: "/api/bots/update";
  readonly getDocument: "/api/bots/documents/get";
  readonly saveDocument: "/api/bots/documents/save";
  readonly delete: "/api/bots/delete";
  readonly listTasks: "/api/bots/tasks";
  readonly createTask: "/api/bots/tasks/create";
  readonly updateTask: "/api/bots/tasks/update";
  readonly answerDecision: "/api/bots/decisions/answer";
  readonly replyDecision: "/api/bots/decisions/reply";
  readonly correctDelegated: "/api/bots/delegated/correct";
  readonly updatePolicy: "/api/bots/policy/update";
  readonly inbox: "/api/bots/inbox";
  readonly submitDelivery: "/api/bots/delivery/submit";
  readonly listProofs: "/api/bots/proofs";
  readonly getProofDiff: "/api/bots/proofs/diff";
  readonly openPreview: "/api/bots/preview/open";
  readonly wakePreview: "/api/bots/preview/wake";
  readonly snapshotKey: "/api/bots/snapshot-key";
  readonly publishSnapshots: "/api/bots/snapshots/publish";
  readonly exportMigration: "/api/bots/migration/export";
  readonly importMigration: "/api/bots/migration/import";
} = {
  list: "/api/bots",
  create: "/api/bots/create",
  get: "/api/bots/get",
  message: "/api/bots/message",
  stop: "/api/bots/stop",
  stream: "/api/bots/stream",
  markRead: "/api/bots/mark-read",
  update: "/api/bots/update",
  getDocument: "/api/bots/documents/get",
  saveDocument: "/api/bots/documents/save",
  delete: "/api/bots/delete",
  listTasks: "/api/bots/tasks",
  createTask: "/api/bots/tasks/create",
  updateTask: "/api/bots/tasks/update",
  answerDecision: "/api/bots/decisions/answer",
  replyDecision: "/api/bots/decisions/reply",
  correctDelegated: "/api/bots/delegated/correct",
  updatePolicy: "/api/bots/policy/update",
  inbox: "/api/bots/inbox",
  submitDelivery: "/api/bots/delivery/submit",
  listProofs: "/api/bots/proofs",
  getProofDiff: "/api/bots/proofs/diff",
  openPreview: "/api/bots/preview/open",
  wakePreview: "/api/bots/preview/wake",
  snapshotKey: "/api/bots/snapshot-key",
  publishSnapshots: "/api/bots/snapshots/publish",
  exportMigration: "/api/bots/migration/export",
  importMigration: "/api/bots/migration/import",
};

export const BOT_RUNTIME_TARGETS = ["local", "cloud"] as const;
export type BotRuntimeTarget = (typeof BOT_RUNTIME_TARGETS)[number];

export const BOT_STATUSES = ["active", "paused", "quota_exhausted"] as const;
export type BotStatus = (typeof BOT_STATUSES)[number];

export const BOT_AGENT_DRIVERS = ["claude-code", "codex", "opencode"] as const;
export type BotAgentDriver = (typeof BOT_AGENT_DRIVERS)[number];

export const BOT_DOCUMENT_KINDS = ["soul", "memory"] as const;
export type BotDocumentKind = (typeof BOT_DOCUMENT_KINDS)[number];

export const BOT_ID_PATTERN: RegExp = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;
export const botIdSchema: z.ZodString = z.string().regex(BOT_ID_PATTERN);

export const botPresetIdSchema: z.ZodType<BotPresetId> = z.enum(BOT_PRESET_IDS);
export const botRuntimeTargetSchema: z.ZodType<BotRuntimeTarget> = z.enum(BOT_RUNTIME_TARGETS);
export const botStatusSchema: z.ZodType<BotStatus> = z.enum(BOT_STATUSES);
export const botAgentDriverSchema: z.ZodType<BotAgentDriver> = z.enum(BOT_AGENT_DRIVERS);
export const botDocumentKindSchema: z.ZodType<BotDocumentKind> = z.enum(BOT_DOCUMENT_KINDS);

export const botAvatarToneSchema: z.ZodType<BotAvatarTone> = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);

export const botAvatarSchema: z.ZodType<BotAvatar> = z.object({
  seed: z.number().int().min(1).max(9999),
  tone: botAvatarToneSchema,
});

/** Summary row rendered in the sidebar Bots list and header capsule. */
export interface BotSummary {
  readonly id: string;
  readonly environmentId: string;
  readonly name: string;
  readonly preset: BotPresetId;
  readonly avatar: BotAvatar;
  readonly responsibility: string;
  readonly runtime: BotRuntimeTarget;
  readonly agentDriver: BotAgentDriver;
  readonly status: BotStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastActivityAt: number;
  readonly lastMessagePreview: string;
  readonly lastMessageSeq: number;
  readonly readSeq: number;
  readonly unread: boolean;
  readonly needsYouCount: number;
  readonly inProgressCount: number;
  readonly pausedAt: number | null;
  readonly soulUpdatedAt: number;
  readonly soulUpdatedBy: "user" | "bot";
  readonly memoryUpdatedAt: number;
  readonly memoryUpdatedBy: "user" | "bot";
  readonly memoryNoteCount: number;
  readonly autonomyLevel: BotAutonomyLevel;
  readonly guardrails: readonly BotGuardrailRule[];
}

export const botSummarySchema: z.ZodType<BotSummary> = z.object({
  id: botIdSchema,
  environmentId: z.string().min(1).max(128),
  name: z.string().min(1).max(80),
  preset: botPresetIdSchema,
  avatar: botAvatarSchema,
  responsibility: z.string().max(2000),
  runtime: botRuntimeTargetSchema,
  agentDriver: botAgentDriverSchema,
  status: botStatusSchema,
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  lastActivityAt: z.number().int(),
  lastMessagePreview: z.string().max(400),
  lastMessageSeq: z.number().int().nonnegative(),
  readSeq: z.number().int().nonnegative(),
  unread: z.boolean(),
  needsYouCount: z.number().int().nonnegative(),
  inProgressCount: z.number().int().nonnegative(),
  pausedAt: z.number().int().nullable(),
  soulUpdatedAt: z.number().int(),
  soulUpdatedBy: z.enum(["user", "bot"]),
  memoryUpdatedAt: z.number().int(),
  memoryUpdatedBy: z.enum(["user", "bot"]),
  memoryNoteCount: z.number().int().nonnegative(),
  autonomyLevel: botAutonomyLevelSchema,
  guardrails: z.array(botGuardrailRuleSchema),
});

/** Individual entry inside a collapsed `"Worked for ..."` activity summary line. */
export type BotActivityEntry =
  | {
      readonly kind: "memory_receipt";
      readonly id: string;
      readonly summary: string;
      readonly addedLine: string;
      readonly createdAt: number;
    }
  | {
      readonly kind: "tool_activity";
      readonly id: string;
      readonly toolName: string;
      readonly summary: string;
      readonly createdAt: number;
    }
  | {
      readonly kind: "turn_steered";
      readonly id: string;
      readonly summary: string;
      readonly createdAt: number;
    }
  | {
      readonly kind: "delegated_answer";
      readonly id: string;
      readonly delegatedAnswerId: string;
      readonly taskId: string;
      readonly taskNumber: number;
      readonly question: string;
      readonly answer: string;
      readonly policyReason: string;
      readonly corrected?: boolean | undefined;
      readonly correctionText?: string | undefined;
      readonly createdAt: number;
    }
  | {
      readonly kind: "task_event";
      readonly id: string;
      readonly taskId: string;
      readonly taskNumber: number;
      readonly summary: string;
      readonly terminalRef?: BotTerminalRef | undefined;
      readonly createdAt: number;
    }
  | {
      readonly kind: "skill_receipt";
      readonly id: string;
      readonly summary: string;
      readonly skillSlug: string;
      readonly versionNumber: number;
      readonly tainted: boolean;
      readonly createdAt: number;
    }
  | {
      readonly kind: "migration_receipt";
      readonly id: string;
      readonly summary: string;
      readonly sourceEnvironmentName: string;
      readonly targetEnvironmentName: string;
      readonly createdAt: number;
    };

export const botActivityEntrySchema: z.ZodType<BotActivityEntry> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("memory_receipt"),
    id: z.string().min(1).max(128),
    summary: z.string().min(1).max(400),
    addedLine: z.string().min(1).max(2000),
    createdAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("tool_activity"),
    id: z.string().min(1).max(128),
    toolName: z.string().min(1).max(128),
    summary: z.string().min(1).max(400),
    createdAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("turn_steered"),
    id: z.string().min(1).max(128),
    summary: z.string().min(1).max(400),
    createdAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("delegated_answer"),
    id: z.string().min(1).max(128),
    delegatedAnswerId: z.string().min(1).max(128),
    taskId: z.string().min(1).max(128),
    taskNumber: z.number().int().positive(),
    question: z.string().min(1).max(2000),
    answer: z.string().min(1).max(2000),
    policyReason: z.string().min(1).max(400),
    corrected: z.boolean().optional(),
    correctionText: z.string().max(2000).optional(),
    createdAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("task_event"),
    id: z.string().min(1).max(128),
    taskId: z.string().min(1).max(128),
    taskNumber: z.number().int().positive(),
    summary: z.string().min(1).max(400),
    terminalRef: botTerminalRefSchema.optional(),
    createdAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("skill_receipt"),
    id: z.string().min(1).max(128),
    summary: z.string().min(1).max(400),
    skillSlug: z.string().min(1).max(64),
    versionNumber: z.number().int().positive(),
    tainted: z.boolean(),
    createdAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("migration_receipt"),
    id: z.string().min(1).max(128),
    summary: z.string().min(1).max(400),
    sourceEnvironmentName: z.string().min(1).max(120),
    targetEnvironmentName: z.string().min(1).max(120),
    createdAt: z.number().int(),
  }),
]);

const botReplyPartIdSchema = z.string().min(1).max(128);

export const botReplyPartSchema: z.ZodReadonly<
  z.ZodDiscriminatedUnion<
    [
      z.ZodObject<{ kind: z.ZodLiteral<"text">; id: z.ZodString; text: z.ZodString }>,
      z.ZodObject<{
        kind: z.ZodLiteral<"activity">;
        id: z.ZodString;
        entries: z.ZodReadonly<z.ZodArray<typeof botActivityEntrySchema>>;
      }>,
      z.ZodObject<{
        kind: z.ZodLiteral<"status">;
        id: z.ZodString;
        status: z.ZodEnum<{ thinking: "thinking"; writing: "writing"; tool: "tool" }>;
        toolName: z.ZodOptional<z.ZodString>;
      }>,
    ],
    "kind"
  >
> = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("text"),
      id: botReplyPartIdSchema,
      text: z.string(),
    }),
    z.object({
      kind: z.literal("activity"),
      id: botReplyPartIdSchema,
      entries: z.array(botActivityEntrySchema).readonly(),
    }),
    z.object({
      kind: z.literal("status"),
      id: botReplyPartIdSchema,
      status: z.enum(["thinking", "writing", "tool"]),
      toolName: z.string().min(1).max(128).optional(),
    }),
  ])
  .readonly();

export type BotReplyPart = z.infer<typeof botReplyPartSchema>;

export function botReplyText(parts: readonly BotReplyPart[]): string {
  return parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n");
}

/** Normalized item in a Bot's single continuous BotConversation (persisted in `bot_conversation_items`). */
export type BotConversationItem =
  | {
      readonly kind: "user_message";
      readonly id: string;
      readonly botId: string;
      readonly seq: number;
      readonly turnId: string;
      readonly text: string;
      readonly steered?: boolean | undefined;
      readonly replyToCardId?: string | undefined;
      readonly replyToTaskNumber?: number | undefined;
      readonly replyToTitle?: string | undefined;
      readonly createdAt: number;
    }
  | {
      readonly kind: "assistant_message";
      readonly id: string;
      readonly botId: string;
      readonly seq: number;
      readonly turnId: string;
      readonly parts: readonly BotReplyPart[];
      readonly durationMs?: number | undefined;
      readonly createdAt: number;
    }
  | {
      readonly kind: "activity_summary";
      readonly id: string;
      readonly botId: string;
      readonly seq: number;
      readonly turnId: string;
      readonly label: string;
      readonly durationMs: number;
      readonly entries: readonly BotActivityEntry[];
      readonly createdAt: number;
    }
  | {
      readonly kind: "system_notice";
      readonly id: string;
      readonly botId: string;
      readonly seq: number;
      readonly code: "created" | "paused" | "resumed" | "migrated" | "stopped";
      readonly text: string;
      readonly createdAt: number;
    }
  | {
      readonly kind: "decision_card";
      readonly id: string;
      readonly botId: string;
      readonly seq: number;
      readonly cardId: string;
      readonly taskId?: string | undefined;
      readonly taskNumber?: number | undefined;
      readonly createdAt: number;
    };

export const botConversationItemSchema: z.ZodType<BotConversationItem> = z.discriminatedUnion(
  "kind",
  [
    z.object({
      kind: z.literal("user_message"),
      id: z.string().min(1).max(128),
      botId: botIdSchema,
      seq: z.number().int().positive(),
      turnId: z.string().min(1).max(128),
      text: z.string(),
      steered: z.boolean().optional(),
      replyToCardId: z.string().min(1).max(128).optional(),
      replyToTaskNumber: z.number().int().positive().optional(),
      replyToTitle: z.string().max(200).optional(),
      createdAt: z.number().int(),
    }),
    z.object({
      kind: z.literal("assistant_message"),
      id: z.string().min(1).max(128),
      botId: botIdSchema,
      seq: z.number().int().positive(),
      turnId: z.string().min(1).max(128),
      parts: z.array(botReplyPartSchema),
      durationMs: z.number().int().nonnegative().optional(),
      createdAt: z.number().int(),
    }),
    z.object({
      kind: z.literal("activity_summary"),
      id: z.string().min(1).max(128),
      botId: botIdSchema,
      seq: z.number().int().positive(),
      turnId: z.string().min(1).max(128),
      label: z.string().min(1).max(120),
      durationMs: z.number().int().nonnegative(),
      entries: z.array(botActivityEntrySchema),
      createdAt: z.number().int(),
    }),
    z.object({
      kind: z.literal("system_notice"),
      id: z.string().min(1).max(128),
      botId: botIdSchema,
      seq: z.number().int().positive(),
      code: z.enum(["created", "paused", "resumed", "migrated", "stopped"]),
      text: z.string().min(1).max(400),
      createdAt: z.number().int(),
    }),
    z.object({
      kind: z.literal("decision_card"),
      id: z.string().min(1).max(128),
      botId: botIdSchema,
      seq: z.number().int().positive(),
      cardId: z.string().min(1).max(128),
      taskId: z.string().min(1).max(128).optional(),
      taskNumber: z.number().int().positive().optional(),
      createdAt: z.number().int(),
    }),
  ],
);

/** Maximum character length for `SOUL.md` and `MEMORY.md` Bot documents. */
export const MAX_BOT_DOCUMENT_CHARS = 256_000;

/**
 * Terminal states of a Bot turn (ADR-0057): every turn leaves `running` for one of these.
 * `failed` = the Bot model could not answer; `interrupted` = Host daemon restarted mid-turn;
 * `unanswered` = superseded by steering or nothing to answer; `aborted` = stopped on purpose.
 */
export const BOT_TURN_TERMINAL_STATUSES = [
  "done",
  "failed",
  "interrupted",
  "unanswered",
  "aborted",
] as const;
export type BotTurnTerminalStatus = (typeof BOT_TURN_TERMINAL_STATUSES)[number];

/** Editable Bot document (`SOUL.md` or `MEMORY.md`) stored on disk inside the Bot directory. */
export interface BotDocument {
  readonly kind: BotDocumentKind;
  readonly fileName: "SOUL.md" | "MEMORY.md";
  readonly content: string;
  readonly updatedAt: number;
  readonly updatedBy: "user" | "bot";
}

export const botDocumentSchema: z.ZodType<BotDocument> = z.object({
  kind: botDocumentKindSchema,
  fileName: z.enum(["SOUL.md", "MEMORY.md"]),
  content: z.string().max(MAX_BOT_DOCUMENT_CHARS),
  updatedAt: z.number().int(),
  updatedBy: z.enum(["user", "bot"]),
});

/** Snapshot of an in-flight BotTurn while streaming. */
export interface ActiveBotTurn {
  readonly turnId: string;
  readonly startedAt: number;
  readonly parts: readonly BotReplyPart[];
}

export const activeBotTurnSchema: z.ZodType<ActiveBotTurn> = z.object({
  turnId: z.string().min(1).max(128),
  startedAt: z.number().int(),
  parts: z.array(botReplyPartSchema),
});

// ---- Request & Response Wire Schemas ----

export interface CreateBotRequest {
  readonly name: string;
  readonly preset: BotPresetId;
  readonly avatar: BotAvatar;
  readonly responsibility?: string | undefined;
  readonly runtime?: BotRuntimeTarget | undefined;
  readonly agentDriver?: BotAgentDriver | undefined;
  readonly imports?:
    | {
        readonly soul?: string | undefined;
        readonly memory?: string | undefined;
        readonly agents?: string | undefined;
      }
    | undefined;
}

export const createBotRequestSchema: z.ZodType<CreateBotRequest> = z.object({
  name: z.string().trim().min(1).max(80),
  preset: botPresetIdSchema,
  avatar: botAvatarSchema,
  responsibility: z.string().max(2000).optional(),
  runtime: botRuntimeTargetSchema.optional(),
  agentDriver: botAgentDriverSchema.optional(),
  imports: z
    .object({
      soul: z.string().max(128_000).optional(),
      memory: z.string().max(128_000).optional(),
      agents: z.string().max(128_000).optional(),
    })
    .optional(),
});

/** Build the minimal blank `CreateBotRequest` shared by Web and Mobile New Bot flows. */
export function buildNewBotCreateRequest(input: {
  readonly name: string;
  readonly avatar: BotAvatar;
  readonly runtime: BotRuntimeTarget;
  readonly agentDriver?: BotAgentDriver | undefined;
}): CreateBotRequest {
  return {
    name: input.name.trim(),
    preset: "blank",
    avatar: input.avatar,
    responsibility: "",
    runtime: input.runtime,
    agentDriver: input.agentDriver ?? "claude-code",
  };
}

export interface CreateBotResponse {
  readonly bot: BotSummary;
  readonly items: readonly BotConversationItem[];
  readonly documents: readonly BotDocument[];
  /**
   * Model readiness right after create, once Host daemon picked the first `Ready` coding plan (or
   * none). Absent only when the Bot runtime has no Model readiness source.
   */
  readonly modelReadiness?: BotModelReadiness | undefined;
}

export interface ListBotsResponse {
  readonly environmentId: string;
  readonly revision: number;
  readonly bots: readonly BotSummary[];
}

export const listBotsResponseSchema: z.ZodType<ListBotsResponse> = z.object({
  environmentId: z.string().min(1).max(128),
  revision: z.number().int().nonnegative(),
  bots: z.array(botSummarySchema),
});

export interface GetBotRequest {
  readonly botId: string;
  readonly protocolVersion?: number | undefined;
}

export const getBotRequestSchema: z.ZodType<GetBotRequest> = z.object({
  botId: botIdSchema,
  protocolVersion: requestedBotConversationVersion,
});

/**
 * Model readiness of a Bot (ADR-0057, design decision 0122), computed by Host daemon and carried on
 * the Bot view and stream. Mirrors `@sigo/model-access` `ModelReadiness`; the two contexts stay
 * import-free of each other (ADR-0031) and Host daemon wires them.
 */
export const BOT_MODEL_READINESS_STATES = [
  "ready",
  "no_model",
  "not_found",
  "sign_in_required",
  "limit_reached",
  "credential_rejected",
] as const;
export type BotModelReadinessState = (typeof BOT_MODEL_READINESS_STATES)[number];

export const BOT_CODING_PLANS = ["claude-code", "codex", "antigravity"] as const;
export type BotCodingPlan = (typeof BOT_CODING_PLANS)[number];

export type BotModelReadinessFix =
  | { readonly kind: "open_model_settings" }
  | {
      readonly kind: "install";
      readonly codingPlan: BotCodingPlan;
      readonly command?: string | undefined;
      readonly guideUrl: string;
    }
  | { readonly kind: "sign_in"; readonly codingPlan: BotCodingPlan; readonly command: string }
  | { readonly kind: "wait_for_reset"; readonly resetsAt: number | null }
  | { readonly kind: "replace_key"; readonly credentialId?: string | undefined }
  | {
      readonly kind: "add_credit";
      readonly credentialId?: string | undefined;
      readonly providerName?: string | undefined;
      readonly billingUrl?: string | undefined;
    };

export interface BotModelReadiness {
  readonly state: BotModelReadinessState;
  readonly codingPlan?: BotCodingPlan | undefined;
  readonly credentialId?: string | undefined;
  readonly fix: BotModelReadinessFix | null;
  readonly checkedAt: number | null;
}

const botCodingPlanSchema = z.enum(BOT_CODING_PLANS);

export const botModelReadinessSchema: z.ZodType<BotModelReadiness> = z.object({
  state: z.enum(BOT_MODEL_READINESS_STATES),
  codingPlan: botCodingPlanSchema.optional(),
  credentialId: z.string().min(1).max(128).optional(),
  fix: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("open_model_settings") }),
      z.object({
        kind: z.literal("install"),
        codingPlan: botCodingPlanSchema,
        command: z.string().min(1).max(200).optional(),
        guideUrl: z.string().url().max(400),
      }),
      z.object({
        kind: z.literal("sign_in"),
        codingPlan: botCodingPlanSchema,
        command: z.string().min(1).max(200),
      }),
      z.object({ kind: z.literal("wait_for_reset"), resetsAt: z.number().int().nullable() }),
      z.object({
        kind: z.literal("replace_key"),
        credentialId: z.string().min(1).max(128).optional(),
      }),
      z.object({
        kind: z.literal("add_credit"),
        credentialId: z.string().min(1).max(128).optional(),
        providerName: z.string().min(1).max(120).optional(),
        billingUrl: z.string().url().max(400).optional(),
      }),
    ])
    .nullable(),
  checkedAt: z.number().int().nullable(),
});

export const createBotResponseSchema: z.ZodType<CreateBotResponse> = z.object({
  bot: botSummarySchema,
  items: z.array(botConversationItemSchema),
  documents: z.array(botDocumentSchema),
  modelReadiness: botModelReadinessSchema.optional(),
});

/** HTTP status of a send refused because the Bot model is not `Ready` (ADR-0057). */
export const BOT_MODEL_NOT_READY_STATUS = 412;

/**
 * Body of a send refused because the Bot model is not `Ready`: no turn ran and nothing was added
 * to the conversation; clients show the fix card for `modelReadiness` (decision 0122).
 */
export interface BotModelNotReadyResponse {
  readonly error: "model_not_ready";
  readonly message: string;
  readonly modelReadiness: BotModelReadiness;
  /** The typed `ModelAccessError` behind the refusal (for example `sign_in_required`). */
  readonly normalizedError?: BotModelAccessError | undefined;
}

/**
 * Normalized `ModelAccessError` of a refused send. Mirrors `@sigo/model-access`
 * `NormalizedModelError` without importing it (ADR-0031); Host daemon fills it.
 */
export interface BotModelAccessError {
  readonly kind: string;
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly billingMode?: string | undefined;
  readonly resetsAt?: number | undefined;
  readonly detail?: string | undefined;
}

export const botModelAccessErrorSchema: z.ZodType<BotModelAccessError> = z.object({
  kind: z.string().min(1).max(80),
  code: z.string().min(1).max(80),
  message: z.string().min(1).max(600),
  retryable: z.boolean(),
  billingMode: z.string().min(1).max(40).optional(),
  resetsAt: z.number().int().positive().optional(),
  detail: z.string().max(1000).optional(),
});

export const botModelNotReadyResponseSchema: z.ZodType<BotModelNotReadyResponse> = z.object({
  error: z.literal("model_not_ready"),
  message: z.string(),
  modelReadiness: botModelReadinessSchema,
  normalizedError: botModelAccessErrorSchema.optional(),
});

export interface GetBotResponse {
  readonly bot: BotSummary;
  readonly items: readonly BotConversationItem[];
  readonly documents: readonly BotDocument[];
  readonly tasks: readonly BotTask[];
  readonly decisionCards: readonly BotDecisionCardView[];
  readonly delegatedAnswers: readonly BotDelegatedAnswer[];
  readonly proofs: readonly BotDeliveryProof[];
  readonly activeTurn: ActiveBotTurn | null;
  /** Absent only when the Bot runtime has no Model readiness source (tests without model access). */
  readonly modelReadiness?: BotModelReadiness | undefined;
}

export const getBotResponseSchema: z.ZodType<GetBotResponse> = z.object({
  bot: botSummarySchema,
  items: z.array(botConversationItemSchema),
  documents: z.array(botDocumentSchema),
  tasks: z.array(botTaskSchema),
  decisionCards: z.array(botDecisionCardViewSchema),
  delegatedAnswers: z.array(botDelegatedAnswerSchema),
  proofs: z.array(botDeliveryProofSchema),
  activeTurn: activeBotTurnSchema.nullable(),
  modelReadiness: botModelReadinessSchema.optional(),
});

export interface SendBotMessageRequest {
  readonly botId: string;
  readonly text: string;
  readonly operationId: string;
  /** Optional untrusted external source label (e.g., `"github:issue"`, `"webhook:sentry"`): wraps text in randomized nonce fence and marks turn tainted. */
  readonly untrustedSource?: string | undefined;
}

export const sendBotMessageRequestSchema: z.ZodType<SendBotMessageRequest> = z.object({
  botId: botIdSchema,
  text: z.string().trim().min(1).max(32_000),
  operationId: z.string().min(1).max(128),
  untrustedSource: z.string().trim().min(1).max(160).optional(),
});

export interface SendBotMessageResponse {
  readonly bot: BotSummary;
  readonly turnId: string;
  readonly userItem: BotConversationItem;
  readonly steered: boolean;
}

export const sendBotMessageResponseSchema: z.ZodType<SendBotMessageResponse> = z.object({
  bot: botSummarySchema,
  turnId: z.string().min(1).max(128),
  userItem: botConversationItemSchema,
  steered: z.boolean(),
});

export interface StopBotTurnRequest {
  readonly botId: string;
  readonly turnId: string;
}

export const stopBotTurnRequestSchema: z.ZodType<StopBotTurnRequest> = z.object({
  botId: botIdSchema,
  turnId: z.string().min(1).max(128),
});

export type StopBotTurnResponse =
  | { readonly status: "stopped" }
  | { readonly status: "noop" }
  | {
      readonly status: "failed";
      readonly reason: "starting" | "finished" | "unavailable" | "still_working";
    };

export const stopBotTurnResponseSchema: z.ZodType<StopBotTurnResponse> = z.discriminatedUnion(
  "status",
  [
    z.object({ status: z.literal("stopped") }),
    z.object({ status: z.literal("noop") }),
    z.object({
      status: z.literal("failed"),
      reason: z.enum(["starting", "finished", "unavailable", "still_working"]),
    }),
  ],
);

export interface MarkBotReadRequest {
  readonly botId: string;
  readonly readSeq: number;
}

export const markBotReadRequestSchema: z.ZodType<MarkBotReadRequest> = z.object({
  botId: botIdSchema,
  readSeq: z.number().int().nonnegative(),
});

export interface MarkBotReadResponse {
  readonly bot: BotSummary;
}

export const markBotReadResponseSchema: z.ZodType<MarkBotReadResponse> = z.object({
  bot: botSummarySchema,
});

export interface UpdateBotRequest {
  readonly botId: string;
  readonly action: "pause" | "resume" | "rename";
  readonly name?: string | undefined;
}

export const updateBotRequestSchema: z.ZodType<UpdateBotRequest> = z.object({
  botId: botIdSchema,
  action: z.enum(["pause", "resume", "rename"]),
  name: z.string().trim().min(1).max(80).optional(),
});

export interface UpdateBotResponse {
  readonly bot: BotSummary;
}

export const updateBotResponseSchema: z.ZodType<UpdateBotResponse> = z.object({
  bot: botSummarySchema,
});

export interface GetBotDocumentRequest {
  readonly botId: string;
  readonly kind: BotDocumentKind;
}

export const getBotDocumentRequestSchema: z.ZodType<GetBotDocumentRequest> = z.object({
  botId: botIdSchema,
  kind: botDocumentKindSchema,
});

export interface GetBotDocumentResponse {
  readonly document: BotDocument;
}

export const getBotDocumentResponseSchema: z.ZodType<GetBotDocumentResponse> = z.object({
  document: botDocumentSchema,
});

export interface SaveBotDocumentRequest {
  readonly botId: string;
  readonly kind: BotDocumentKind;
  readonly content: string;
}

export const saveBotDocumentRequestSchema: z.ZodType<SaveBotDocumentRequest> = z.object({
  botId: botIdSchema,
  kind: botDocumentKindSchema,
  content: z.string().max(MAX_BOT_DOCUMENT_CHARS),
});

export interface SaveBotDocumentResponse {
  readonly document: BotDocument;
  readonly bot: BotSummary;
}

export const saveBotDocumentResponseSchema: z.ZodType<SaveBotDocumentResponse> = z.object({
  document: botDocumentSchema,
  bot: botSummarySchema,
});

export interface DeleteBotRequest {
  readonly botId: string;
}

export const deleteBotRequestSchema: z.ZodType<DeleteBotRequest> = z.object({
  botId: botIdSchema,
});

export interface DeleteBotResponse {
  readonly deleted: true;
  readonly botId: string;
}

export const deleteBotResponseSchema: z.ZodType<DeleteBotResponse> = z.object({
  deleted: z.literal(true),
  botId: botIdSchema,
});

// ---- Tasks, DecisionCards, DelegatedAnswers, Policy, and Bot Inbox Wire Schemas ----

export interface ListBotTasksRequest {
  readonly botId: string;
}

export const listBotTasksRequestSchema: z.ZodType<ListBotTasksRequest> = z.object({
  botId: botIdSchema,
});

export interface ListBotTasksResponse {
  readonly tasks: readonly BotTask[];
  readonly decisionCards: readonly BotDecisionCardView[];
  readonly delegatedAnswers: readonly BotDelegatedAnswer[];
}

export const listBotTasksResponseSchema: z.ZodType<ListBotTasksResponse> = z.object({
  tasks: z.array(botTaskSchema),
  decisionCards: z.array(botDecisionCardViewSchema),
  delegatedAnswers: z.array(botDelegatedAnswerSchema),
});

export interface CreateBotTaskRequest {
  readonly botId: string;
  readonly title: string;
  readonly source?: string | undefined;
  readonly acceptanceCriteria?: readonly string[] | undefined;
  readonly startSession?: boolean | undefined;
  readonly command?: string | undefined;
  readonly cwd?: string | undefined;
}

export const createBotTaskRequestSchema: z.ZodType<CreateBotTaskRequest> = z.object({
  botId: botIdSchema,
  title: z.string().trim().min(1).max(200),
  source: z.string().trim().min(1).max(80).optional(),
  acceptanceCriteria: z.array(z.string().trim().min(1).max(400)).max(20).optional(),
  startSession: z.boolean().optional(),
  command: z.string().trim().min(1).max(1000).optional(),
  cwd: z.string().trim().min(1).max(4096).optional(),
});

export interface CreateBotTaskResponse {
  readonly bot: BotSummary;
  readonly task: BotTask;
}

export const createBotTaskResponseSchema: z.ZodType<CreateBotTaskResponse> = z.object({
  bot: botSummarySchema,
  task: botTaskSchema,
});

export interface UpdateBotTaskRequest {
  readonly botId: string;
  readonly taskId: string;
  readonly action: "mark_read" | "cancel" | "set_status";
  readonly status?: BotTaskStatus | undefined;
  readonly criteria?: readonly BotTaskCriterion[] | undefined;
}

export const updateBotTaskRequestSchema: z.ZodType<UpdateBotTaskRequest> = z.object({
  botId: botIdSchema,
  taskId: z.string().min(1).max(128),
  action: z.enum(["mark_read", "cancel", "set_status"]),
  status: botTaskStatusSchema.optional(),
  criteria: z.array(botTaskCriterionSchema).max(20).optional(),
});

export interface UpdateBotTaskResponse {
  readonly bot: BotSummary;
  readonly task: BotTask;
}

export const updateBotTaskResponseSchema: z.ZodType<UpdateBotTaskResponse> = z.object({
  bot: botSummarySchema,
  task: botTaskSchema,
});

const botDecisionAnswerSchema: z.ZodType<BotDecisionAnswer> = z.union([
  questionDecisionAnswerSchema,
  guardrailDecisionAnswerSchema,
  errorDecisionAnswerSchema,
  deliveryDecisionAnswerSchema,
  settingDecisionAnswerSchema,
]);

export interface AnswerDecisionCardRequest {
  readonly botId: string;
  readonly cardId: string;
  readonly expectedVersion: number;
  readonly answer: BotDecisionAnswer;
  readonly deviceLabel?: string | undefined;
}

export const answerDecisionCardRequestSchema: z.ZodType<AnswerDecisionCardRequest> = z.object({
  botId: botIdSchema,
  cardId: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  answer: botDecisionAnswerSchema,
  deviceLabel: z.string().trim().min(1).max(120).optional(),
});

export type AnswerDecisionCardResponse =
  | {
      readonly ok: true;
      readonly card: BotDecisionCardView;
      readonly bot: BotSummary;
      readonly task?: BotTask | undefined;
    }
  | {
      readonly ok: false;
      readonly reason: "conflict" | "already_settled" | "expired" | "invalid_answer" | "not_found";
      readonly detail?: string | undefined;
      readonly card?: BotDecisionCardView | undefined;
    };

export const answerDecisionCardResponseSchema: z.ZodType<AnswerDecisionCardResponse> =
  z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      card: botDecisionCardViewSchema,
      bot: botSummarySchema,
      task: botTaskSchema.optional(),
    }),
    z.object({
      ok: z.literal(false),
      reason: z.enum(["conflict", "already_settled", "expired", "invalid_answer", "not_found"]),
      detail: z.string().optional(),
      card: botDecisionCardViewSchema.optional(),
    }),
  ]);

export interface ReplyDecisionCardRequest {
  readonly botId: string;
  readonly cardId: string;
  readonly text: string;
  readonly operationId: string;
}

export const replyDecisionCardRequestSchema: z.ZodType<ReplyDecisionCardRequest> = z.object({
  botId: botIdSchema,
  cardId: z.string().min(1).max(128),
  text: z.string().trim().min(1).max(32_000),
  operationId: z.string().min(1).max(128),
});

export interface ReplyDecisionCardResponse {
  readonly bot: BotSummary;
  readonly userItem: BotConversationItem;
  readonly routedToTerminal: boolean;
}

export const replyDecisionCardResponseSchema: z.ZodType<ReplyDecisionCardResponse> = z.object({
  bot: botSummarySchema,
  userItem: botConversationItemSchema,
  routedToTerminal: z.boolean(),
});

export interface CorrectDelegatedAnswerRequest {
  readonly botId: string;
  readonly delegatedAnswerId: string;
  readonly correction: string;
}

export const correctDelegatedAnswerRequestSchema: z.ZodType<CorrectDelegatedAnswerRequest> =
  z.object({
    botId: botIdSchema,
    delegatedAnswerId: z.string().min(1).max(128),
    correction: z.string().trim().min(1).max(4000),
  });

export interface CorrectDelegatedAnswerResponse {
  readonly bot: BotSummary;
  readonly delegatedAnswer: BotDelegatedAnswer;
  readonly routedToTerminal: boolean;
}

export const correctDelegatedAnswerResponseSchema: z.ZodType<CorrectDelegatedAnswerResponse> =
  z.object({
    bot: botSummarySchema,
    delegatedAnswer: botDelegatedAnswerSchema,
    routedToTerminal: z.boolean(),
  });

export interface UpdateBotPolicyRequest {
  readonly botId: string;
  readonly autonomyLevel?: BotAutonomyLevel | undefined;
  readonly guardrails?: readonly BotGuardrailRule[] | undefined;
}

export const updateBotPolicyRequestSchema: z.ZodType<UpdateBotPolicyRequest> = z.object({
  botId: botIdSchema,
  autonomyLevel: botAutonomyLevelSchema.optional(),
  guardrails: z.array(botGuardrailRuleSchema).max(32).optional(),
});

export interface UpdateBotPolicyResponse {
  readonly bot: BotSummary;
}

export const updateBotPolicyResponseSchema: z.ZodType<UpdateBotPolicyResponse> = z.object({
  bot: botSummarySchema,
});

export interface SubmitDeliveryProofResponse {
  readonly proof: BotDeliveryProof;
  readonly card: BotDecisionCardView;
  readonly task: BotTask;
  readonly bot: BotSummary;
}

export const submitDeliveryProofResponseSchema: z.ZodType<SubmitDeliveryProofResponse> = z.object({
  proof: botDeliveryProofSchema,
  card: botDecisionCardViewSchema,
  task: botTaskSchema,
  bot: botSummarySchema,
});

export interface BotInboxResponse {
  readonly environmentId: string;
  readonly revision: number;
  readonly entries: readonly BotTaskInboxEntry[];
}

export const botInboxResponseSchema: z.ZodType<BotInboxResponse> = z.object({
  environmentId: z.string().min(1).max(128),
  revision: z.number().int().nonnegative(),
  entries: z.array(botTaskInboxEntrySchema),
});

export interface BotStreamRequest {
  readonly botId?: string | undefined;
  readonly protocolVersion?: number | undefined;
}

export const botStreamRequestSchema: z.ZodType<BotStreamRequest> = z.object({
  botId: botIdSchema.optional(),
  protocolVersion: requestedBotConversationVersion,
});

const botPartEventTargetSchema = {
  revision: z.number().int().nonnegative(),
  botId: botIdSchema,
  turnId: z.string().min(1).max(128),
};

interface BotPartEventTarget {
  readonly revision: number;
  readonly botId: string;
  readonly turnId: string;
}

const botTurnFinishedStatuses = ["done", "stopped", "interrupted", "failed"] as const;

/** NDJSON stream events emitted by Host daemon `/api/bots/stream`. */
export type BotStreamEvent =
  | {
      readonly kind: "snapshot";
      readonly revision: number;
      readonly environmentId: string;
      readonly bots: readonly BotSummary[];
      readonly conversation?: GetBotResponse | undefined;
    }
  | {
      readonly kind: "bots_updated";
      readonly revision: number;
      readonly bots: readonly BotSummary[];
    }
  | {
      readonly kind: "conversation_item";
      readonly revision: number;
      readonly botId: string;
      readonly item: BotConversationItem;
    }
  | (BotPartEventTarget & {
      readonly kind: "part_started";
      readonly startedAt: number;
      readonly part: BotReplyPart;
    })
  | (BotPartEventTarget & {
      readonly kind: "part_delta";
      readonly partId: string;
      readonly offset: number;
      readonly delta: string;
    })
  | (BotPartEventTarget & {
      readonly kind: "part_reset";
      readonly partId: string;
    })
  | (BotPartEventTarget & {
      readonly kind: "part_completed";
      readonly part: BotReplyPart;
    })
  | {
      readonly kind: "turn_finished";
      readonly revision: number;
      readonly botId: string;
      readonly turnId: string;
      readonly status: (typeof botTurnFinishedStatuses)[number];
      readonly bot: BotSummary;
    }
  | {
      readonly kind: "documents_updated";
      readonly revision: number;
      readonly botId: string;
      readonly documents: readonly BotDocument[];
      readonly bot: BotSummary;
    }
  | {
      readonly kind: "task_updated";
      readonly revision: number;
      readonly botId: string;
      readonly task: BotTask;
      readonly bot: BotSummary;
    }
  | {
      readonly kind: "decision_card_updated";
      readonly revision: number;
      readonly botId: string;
      readonly card: BotDecisionCardView;
      readonly bot: BotSummary;
    }
  | {
      readonly kind: "delegated_answer_updated";
      readonly revision: number;
      readonly botId: string;
      readonly delegatedAnswer: BotDelegatedAnswer;
      readonly updatedItem?: BotConversationItem | undefined;
      readonly bot: BotSummary;
    }
  | {
      readonly kind: "proof_updated";
      readonly revision: number;
      readonly botId: string;
      readonly proof: BotDeliveryProof;
      readonly bot: BotSummary;
    }
  | {
      readonly kind: "model_readiness_updated";
      readonly revision: number;
      readonly botId: string;
      readonly modelReadiness: BotModelReadiness;
    }
  | {
      readonly kind: "bot_deleted";
      readonly revision: number;
      readonly botId: string;
    }
  | {
      readonly kind: "heartbeat";
      readonly revision: number;
      readonly at: number;
    };

export const botStreamEventSchema: z.ZodType<BotStreamEvent> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("snapshot"),
    revision: z.number().int().nonnegative(),
    environmentId: z.string().min(1).max(128),
    bots: z.array(botSummarySchema),
    conversation: getBotResponseSchema.optional(),
  }),
  z.object({
    kind: z.literal("bots_updated"),
    revision: z.number().int().nonnegative(),
    bots: z.array(botSummarySchema),
  }),
  z.object({
    kind: z.literal("conversation_item"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    item: botConversationItemSchema,
  }),
  z.object({
    kind: z.literal("part_started"),
    ...botPartEventTargetSchema,
    startedAt: z.number().int(),
    part: botReplyPartSchema,
  }),
  z.object({
    kind: z.literal("part_delta"),
    ...botPartEventTargetSchema,
    partId: botReplyPartIdSchema,
    offset: z.number().int().nonnegative(),
    delta: z.string().min(1),
  }),
  z.object({
    kind: z.literal("part_reset"),
    ...botPartEventTargetSchema,
    partId: botReplyPartIdSchema,
  }),
  z.object({
    kind: z.literal("part_completed"),
    ...botPartEventTargetSchema,
    part: botReplyPartSchema,
  }),
  z.object({
    kind: z.literal("turn_finished"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    turnId: z.string().min(1).max(128),
    status: z.enum(botTurnFinishedStatuses),
    bot: botSummarySchema,
  }),
  z.object({
    kind: z.literal("documents_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    documents: z.array(botDocumentSchema),
    bot: botSummarySchema,
  }),
  z.object({
    kind: z.literal("task_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    task: botTaskSchema,
    bot: botSummarySchema,
  }),
  z.object({
    kind: z.literal("decision_card_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    card: botDecisionCardViewSchema,
    bot: botSummarySchema,
  }),
  z.object({
    kind: z.literal("delegated_answer_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    delegatedAnswer: botDelegatedAnswerSchema,
    updatedItem: botConversationItemSchema.optional(),
    bot: botSummarySchema,
  }),
  z.object({
    kind: z.literal("proof_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    proof: botDeliveryProofSchema,
    bot: botSummarySchema,
  }),
  z.object({
    kind: z.literal("model_readiness_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    modelReadiness: botModelReadinessSchema,
  }),
  z.object({
    kind: z.literal("bot_deleted"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
  }),
  z.object({
    kind: z.literal("heartbeat"),
    revision: z.number().int().nonnegative(),
    at: z.number().int(),
  }),
]);

// ---- Pure Domain Helpers ----

/** Whether a Bot has messages newer than the synced multi-device `readSeq`. */
export function isBotUnread(bot: Pick<BotSummary, "lastMessageSeq" | "readSeq">): boolean {
  return bot.lastMessageSeq > bot.readSeq;
}

/** Format elapsed turn work duration into the collapsed activity pill copy (e.g., `"Worked for 4s"`, `"Worked for 6m"`). */
export function formatWorkedDuration(durationMs: number): string {
  const safeMs = Math.max(0, Math.round(durationMs));
  const seconds = Math.max(1, Math.round(safeMs / 1000));
  if (seconds < 60) return `Worked for ${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Worked for ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `Worked for ${hours}h ${remMinutes}m` : `Worked for ${hours}h`;
}

/**
 * Partition sidebar Bots per Decision 0051:
 * Manually paused Bots with nothing pending (`needsYouCount === 0 && inProgressCount === 0`)
 * fold into `"Paused N"`, unless that Bot is currently open (`openBotId`).
 */
export function partitionSidebarBots(
  bots: readonly BotSummary[],
  openBotId?: string,
): { readonly visible: readonly BotSummary[]; readonly pausedFolded: readonly BotSummary[] } {
  const visible: BotSummary[] = [];
  const pausedFolded: BotSummary[] = [];
  for (const bot of bots) {
    const canFold =
      bot.status === "paused" &&
      bot.needsYouCount === 0 &&
      bot.inProgressCount === 0 &&
      bot.id !== openBotId;
    if (canFold) {
      pausedFolded.push(bot);
    } else {
      visible.push(bot);
    }
  }
  return { visible, pausedFolded };
}

/** Extract a single-line tooltip preview (last sentence or compact excerpt) from message text. */
export function truncatePreview(text: string, maxLength = 160): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

/** Compact relative timestamp for sidebar Bot rows (e.g., `"just now"`, `"2m"`, `"1h"`, `"3d"`). */
export function formatBotRelativeTime(timestampMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d`;
}

// ---- Zero-Wake Snapshots & Bot Migration Wire Schemas (SIGO-379) ----

export interface BotSnapshotKeyResponse {
  readonly environmentId: string;
  readonly keyId: string;
  readonly keyBase64Url: string;
}

export const botSnapshotKeyResponseSchema: z.ZodType<BotSnapshotKeyResponse> = z.object({
  environmentId: z.string().min(1).max(128),
  keyId: z.string().min(1).max(128),
  keyBase64Url: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export interface BotPresenceSnapshotPlaintext {
  readonly version: 1;
  readonly environmentId: string;
  readonly environmentName: string;
  readonly updatedAt: number;
  readonly bots: readonly BotSummary[];
}

export const botPresenceSnapshotPlaintextSchema: z.ZodType<BotPresenceSnapshotPlaintext> = z.object(
  {
    version: z.literal(1),
    environmentId: z.string().min(1).max(128),
    environmentName: z.string().min(1).max(128),
    updatedAt: z.number().int().nonnegative(),
    bots: z.array(botSummarySchema),
  },
);

export interface BotReadArchivePageRef {
  readonly pageId: string;
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly itemCount: number;
  readonly contentHash: string;
}

export const botReadArchivePageRefSchema: z.ZodType<BotReadArchivePageRef> = z.object({
  pageId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  fromSeq: z.number().int().positive(),
  toSeq: z.number().int().positive(),
  itemCount: z.number().int().positive(),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
});

// Migration bundles have a separate contract from the Bot conversation protocol.
const legacyAssistantMessageSchema = z
  .strictObject({
    kind: z.literal("assistant_message"),
    id: z.string().min(1).max(128),
    botId: botIdSchema,
    seq: z.number().int().positive(),
    turnId: z.string().min(1).max(128),
    text: z.string(),
    durationMs: z.number().int().nonnegative().optional(),
    createdAt: z.number().int(),
  })
  .transform(({ text, ...item }): BotConversationItem => ({
    ...item,
    parts: [{ id: "reply", kind: "text", text }],
  }));

const botMigrationConversationItemSchema = z.union([
  botConversationItemSchema,
  legacyAssistantMessageSchema,
]);

export interface BotReadArchivePagePlaintext {
  readonly version: typeof BOT_CONVERSATION_PROTOCOL_VERSION;
  readonly environmentId: string;
  readonly botId: string;
  readonly pageId: string;
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly items: readonly BotConversationItem[];
}

export const botReadArchivePagePlaintextSchema: z.ZodType<BotReadArchivePagePlaintext> = z.object({
  version: z.literal(BOT_CONVERSATION_PROTOCOL_VERSION),
  environmentId: z.string().min(1).max(128),
  botId: botIdSchema,
  pageId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  fromSeq: z.number().int().positive(),
  toSeq: z.number().int().positive(),
  items: z.array(botConversationItemSchema),
});

export interface BotReadSnapshotPlaintext {
  readonly version: typeof BOT_CONVERSATION_PROTOCOL_VERSION;
  readonly environmentId: string;
  readonly environmentName: string;
  readonly updatedAt: number;
  readonly bot: BotSummary;
  readonly items: readonly BotConversationItem[];
  readonly archivePages: readonly BotReadArchivePageRef[];
  readonly documents: readonly BotDocument[];
  readonly tasks: readonly BotTask[];
  readonly decisionCards: readonly BotDecisionCardView[];
  readonly delegatedAnswers: readonly BotDelegatedAnswer[];
  readonly proofs: readonly BotDeliveryProof[];
}

export const botReadSnapshotPlaintextSchema: z.ZodType<BotReadSnapshotPlaintext> = z.object({
  version: z.literal(BOT_CONVERSATION_PROTOCOL_VERSION),
  environmentId: z.string().min(1).max(128),
  environmentName: z.string().min(1).max(128),
  updatedAt: z.number().int().nonnegative(),
  bot: botSummarySchema,
  items: z.array(botConversationItemSchema),
  archivePages: z.array(botReadArchivePageRefSchema),
  documents: z.array(botDocumentSchema),
  tasks: z.array(botTaskSchema),
  decisionCards: z.array(botDecisionCardViewSchema),
  delegatedAnswers: z.array(botDelegatedAnswerSchema),
  proofs: z.array(botDeliveryProofSchema),
});

export interface PublishBotSnapshotsResponse {
  readonly published: boolean;
  readonly presenceSeq: number | null;
  readonly botsPublished: number;
}

export const publishBotSnapshotsResponseSchema: z.ZodType<PublishBotSnapshotsResponse> = z.object({
  published: z.boolean(),
  presenceSeq: z.number().int().positive().nullable(),
  botsPublished: z.number().int().nonnegative(),
});

/** Core `@sigo/bots` data included inside an E2E-encrypted `BotMigrationBundle`. */
export interface BotCoreMigrationData {
  readonly bot: BotSummary;
  readonly nextTaskNumber: number;
  readonly soul: string;
  readonly memory: string;
  readonly items: readonly BotConversationItem[];
  readonly tasks: readonly BotTask[];
  readonly decisionCards: readonly BotDecisionCardView[];
  readonly delegatedAnswers: readonly BotDelegatedAnswer[];
  readonly proofs: readonly BotDeliveryProof[];
}

export const botCoreMigrationDataSchema: z.ZodType<BotCoreMigrationData> = z.object({
  bot: botSummarySchema,
  nextTaskNumber: z.number().int().positive(),
  soul: z.string().max(256_000),
  memory: z.string().max(256_000),
  items: z.array(botMigrationConversationItemSchema),
  tasks: z.array(botTaskSchema),
  decisionCards: z.array(botDecisionCardViewSchema),
  delegatedAnswers: z.array(botDelegatedAnswerSchema),
  proofs: z.array(botDeliveryProofSchema),
});

export interface RepointWebhookRouteTarget {
  readonly routeId: string;
  readonly routineId: string;
  readonly botId: string;
  readonly targetEnvironmentId: string;
  readonly targetIngressPublicKey: string;
}

export const repointWebhookRouteTargetSchema: z.ZodType<RepointWebhookRouteTarget> = z.object({
  routeId: z.string().min(1).max(128),
  routineId: z.string().min(1).max(128),
  botId: botIdSchema,
  targetEnvironmentId: z.string().min(1).max(128),
  targetIngressPublicKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export interface ExportBotMigrationRequest {
  readonly botId: string;
  readonly targetEnvironmentId: string;
  readonly targetRuntime: BotRuntimeTarget;
  readonly activeTaskMode?: "wait" | "interrupt" | undefined;
  readonly checkOnly?: boolean | undefined;
  readonly migrationId?: string | undefined;
  readonly encryptionKeyBase64Url?: string | undefined;
}

export const exportBotMigrationRequestSchema: z.ZodType<ExportBotMigrationRequest> = z.object({
  botId: botIdSchema,
  targetEnvironmentId: z.string().min(1).max(128),
  targetRuntime: botRuntimeTargetSchema,
  activeTaskMode: z.enum(["wait", "interrupt"]).optional(),
  checkOnly: z.boolean().optional(),
  migrationId: z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    .optional(),
  encryptionKeyBase64Url: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
});

export type ExportBotMigrationResponse =
  | {
      readonly status: "active_tasks_running";
      readonly activeTasks: readonly BotTask[];
      readonly pendingAcceptanceCount: number;
    }
  | {
      readonly status: "ready";
      readonly migrationId: string;
      readonly botId: string;
      readonly sourceEnvironmentId: string;
      readonly sourceEnvironmentName: string;
      readonly ciphertext: string;
      readonly contentHash: string;
      readonly keyBase64Url: string;
      readonly interruptedTaskIds: readonly string[];
      readonly pendingAcceptancePreservedCount: number;
    };

export const exportBotMigrationResponseSchema: z.ZodType<ExportBotMigrationResponse> =
  z.discriminatedUnion("status", [
    z.object({
      status: z.literal("active_tasks_running"),
      activeTasks: z.array(botTaskSchema),
      pendingAcceptanceCount: z.number().int().nonnegative(),
    }),
    z.object({
      status: z.literal("ready"),
      migrationId: z.string().min(1).max(128),
      botId: botIdSchema,
      sourceEnvironmentId: z.string().min(1).max(128),
      sourceEnvironmentName: z.string().min(1).max(128),
      ciphertext: z.string().min(16),
      contentHash: z.string().regex(/^[0-9a-f]{64}$/),
      keyBase64Url: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      interruptedTaskIds: z.array(z.string()),
      pendingAcceptancePreservedCount: z.number().int().nonnegative(),
    }),
  ]);

export interface ImportBotMigrationRequest {
  readonly migrationId: string;
  readonly botId: string;
  readonly sourceEnvironmentId: string;
  readonly targetRuntime: BotRuntimeTarget;
  readonly ciphertext: string;
  readonly contentHash: string;
  readonly keyBase64Url: string;
}

export const importBotMigrationRequestSchema: z.ZodType<ImportBotMigrationRequest> = z.object({
  migrationId: z.string().min(1).max(128),
  botId: botIdSchema,
  sourceEnvironmentId: z.string().min(1).max(128),
  targetRuntime: botRuntimeTargetSchema,
  ciphertext: z.string().min(16),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  keyBase64Url: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export interface ImportBotMigrationResponse {
  readonly bot: BotSummary;
  readonly webhookRoutesToRepoint: readonly RepointWebhookRouteTarget[];
  readonly importedSkillsCount: number;
  readonly importedRoutinesCount: number;
  readonly importedTasksCount: number;
}

export const importBotMigrationResponseSchema: z.ZodType<ImportBotMigrationResponse> = z.object({
  bot: botSummarySchema,
  webhookRoutesToRepoint: z.array(repointWebhookRouteTargetSchema),
  importedSkillsCount: z.number().int().nonnegative(),
  importedRoutinesCount: z.number().int().nonnegative(),
  importedTasksCount: z.number().int().nonnegative(),
});

/**
 * Whether a Bot conversation is still in its freshly created first-message state (DeskBotNew board):
 * created notice present, no earlier archived pages, no active turn, at most the opening greeting,
 * and no user message, decision card, or activity summary yet.
 */
export function isBotFirstMessageState(options: {
  readonly items: readonly BotConversationItem[];
  readonly activeTurn?: ActiveBotTurn | null | undefined;
  readonly hasEarlierMessages?: boolean | undefined;
}): boolean {
  if (options.hasEarlierMessages) return false;
  if (options.activeTurn != null) return false;
  let hasCreatedNotice = false;
  let assistantMessages = 0;
  for (const item of options.items) {
    if (item.kind === "system_notice") {
      if (item.code === "created") hasCreatedNotice = true;
      continue;
    }
    if (item.kind === "assistant_message") {
      assistantMessages += 1;
      if (assistantMessages > 1) return false;
      continue;
    }
    if (item.kind === "decision_card") {
      // Onboarding setting cards (such as Connect services for preset bots) may appear before the user's first message.
      continue;
    }
    return false;
  }
  return hasCreatedNotice;
}
