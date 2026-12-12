import { sealedWebhookDeliverySchema } from "@sigo/cloud-environments/contract";
import { z } from "zod";

/** Migration namespace for the `@sigo/routines` bounded context (ADR-0031). */
export const ROUTINES_NAMESPACE = "routines" as const;

/** Required SQLite table/index/trigger prefix for `@sigo/routines` in `bots.sqlite`. */
export const ROUTINES_TABLE_PREFIX = "routine_" as const;

/** Default push Cooldown between alerts from the same Routine (5 minutes). */
export const DEFAULT_ROUTINE_COOLDOWN_MS: number = 5 * 60 * 1000;

/** Maximum queued delivery age before a sealed Webhook delivery expires (5 minutes). */
export const WEBHOOK_DELIVERY_MAX_AGE_MS: number = 5 * 60 * 1000;

/** Default polling interval for deterministic Condition checks (60 seconds). */
export const DEFAULT_CONDITION_POLL_INTERVAL_MS = 60_000;

/** Minimum polling/schedule interval accepted at API boundaries (1 second). */
export const MIN_ROUTINE_INTERVAL_MS = 1_000;

/** Maximum outputs retained per Routine for `RoutineView` narrow context (last 3 used in prompt). */
export const ROUTINE_VIEW_OUTPUT_LIMIT = 3;

export const ROUTINE_TRIGGER_KINDS = ["schedule", "condition", "webhook"] as const;
export type RoutineTriggerKind = (typeof ROUTINE_TRIGGER_KINDS)[number];

export const ROUTINE_MODEL_SLOTS = ["routineCheap", "brain"] as const;
export type RoutineModelSlot = (typeof ROUTINE_MODEL_SLOTS)[number];

export const CONDITION_OPERATORS = ["gt", "gte", "lt", "lte", "increased", "changed"] as const;
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

export const CONDITION_STATES = ["uninitialized", "armed", "triggered"] as const;
export type ConditionStateKind = (typeof CONDITION_STATES)[number];

export const REPOSITORY_CONDITION_METRICS = [
  "behind_count",
  "dirty_files",
  "branch_changed",
  "ci_failed",
  "open_prs",
] as const;
export type RepositoryConditionMetric = (typeof REPOSITORY_CONDITION_METRICS)[number];

export const ROUTINE_PROPOSAL_ACTIONS = ["create", "update", "toggle", "delete"] as const;
export type RoutineProposalAction = (typeof ROUTINE_PROPOSAL_ACTIONS)[number];

/** Host daemon HTTP API paths for `@sigo/routines` (POST-only per ADR-0014). */
export const ROUTINE_API_PATHS: {
  readonly list: "/api/routines";
  readonly get: "/api/routines/get";
  readonly create: "/api/routines/create";
  readonly update: "/api/routines/update";
  readonly toggle: "/api/routines/toggle";
  readonly remove: "/api/routines/delete";
  readonly runNow: "/api/routines/run-now";
  readonly checkConditions: "/api/routines/check-conditions";
  readonly ingestWebhook: "/api/routines/webhook/ingest";
  readonly setMute: "/api/routines/notifications/mute";
  readonly claimProposalUrl: "/api/routines/proposals/claim-url";
} = {
  list: "/api/routines",
  get: "/api/routines/get",
  create: "/api/routines/create",
  update: "/api/routines/update",
  toggle: "/api/routines/toggle",
  remove: "/api/routines/delete",
  runNow: "/api/routines/run-now",
  checkConditions: "/api/routines/check-conditions",
  ingestWebhook: "/api/routines/webhook/ingest",
  setMute: "/api/routines/notifications/mute",
  claimProposalUrl: "/api/routines/proposals/claim-url",
};

const botIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;
const routineIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha256HexPattern = /^[0-9a-f]{64}$/;

export const routineTriggerKindSchema: z.ZodType<RoutineTriggerKind> =
  z.enum(ROUTINE_TRIGGER_KINDS);
export const routineModelSlotSchema: z.ZodType<RoutineModelSlot> = z.enum(ROUTINE_MODEL_SLOTS);
export const conditionOperatorSchema: z.ZodType<ConditionOperator> = z.enum(CONDITION_OPERATORS);
export const conditionStateKindSchema: z.ZodType<ConditionStateKind> = z.enum(CONDITION_STATES);
export const repositoryConditionMetricSchema: z.ZodType<RepositoryConditionMetric> = z.enum(
  REPOSITORY_CONDITION_METRICS,
);

// ---- Trigger Schemas ----

export interface ScheduleTrigger {
  readonly kind: "schedule";
  readonly scheduleKind: "interval" | "cron";
  readonly intervalMs?: number | undefined;
  readonly cron?: string | undefined;
  readonly timezone?: string | undefined;
}

export const scheduleTriggerSchema: z.ZodType<ScheduleTrigger> = z
  .object({
    kind: z.literal("schedule"),
    scheduleKind: z.enum(["interval", "cron"]),
    intervalMs: z
      .number()
      .int()
      .min(MIN_ROUTINE_INTERVAL_MS)
      .max(30 * 24 * 60 * 60 * 1000)
      .optional(),
    cron: z.string().trim().min(9).max(120).optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.scheduleKind === "interval" && val.intervalMs === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "intervalMs is required for interval schedules.",
        path: ["intervalMs"],
      });
    }
    if (val.scheduleKind === "cron" && (!val.cron || val.cron.trim().split(/\s+/).length !== 5)) {
      ctx.addIssue({
        code: "custom",
        message: "cron must be a standard 5-field expression.",
        path: ["cron"],
      });
    }
  });

export type ConditionSource =
  | {
      readonly sourceKind: "repository";
      readonly repoPath: string;
      readonly metric: RepositoryConditionMetric;
    }
  | {
      readonly sourceKind: "connector";
      readonly connectionId: string;
      readonly toolName: string;
      readonly args: Record<string, unknown>;
      readonly metric: string;
    };

export const conditionSourceSchema: z.ZodType<ConditionSource> = z.discriminatedUnion(
  "sourceKind",
  [
    z.object({
      sourceKind: z.literal("repository"),
      repoPath: z.string().trim().min(1).max(4096),
      metric: repositoryConditionMetricSchema,
    }),
    z.object({
      sourceKind: z.literal("connector"),
      connectionId: z.string().trim().min(1).max(128),
      toolName: z.string().trim().min(1).max(128),
      args: z.record(z.string(), z.unknown()),
      metric: z.string().trim().min(1).max(120),
    }),
  ],
);

export interface ConditionTrigger {
  readonly kind: "condition";
  readonly source: ConditionSource;
  readonly operator: ConditionOperator;
  readonly threshold?: number | undefined;
  readonly rearmThreshold?: number | undefined;
  readonly pollIntervalMs: number;
}

export const conditionTriggerSchema: z.ZodType<ConditionTrigger> = z
  .object({
    kind: z.literal("condition"),
    source: conditionSourceSchema,
    operator: conditionOperatorSchema,
    threshold: z.number().finite().optional(),
    rearmThreshold: z.number().finite().optional(),
    pollIntervalMs: z
      .number()
      .int()
      .min(MIN_ROUTINE_INTERVAL_MS)
      .max(24 * 60 * 60 * 1000)
      .default(DEFAULT_CONDITION_POLL_INTERVAL_MS),
  })
  .superRefine((val, ctx) => {
    if (val.operator !== "changed" && val.threshold === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "threshold is required for numeric condition operators.",
        path: ["threshold"],
      });
    }
  });

export interface WebhookTrigger {
  readonly kind: "webhook";
  readonly routeId: string;
  readonly maskedUrl: string;
  readonly hmacHeader?: string | undefined;
  readonly hmacAlgorithm: "sha256";
  readonly hasHmacSecret: boolean;
  readonly relayRegistered: boolean;
}

export const webhookTriggerSchema: z.ZodType<WebhookTrigger> = z.object({
  kind: z.literal("webhook"),
  routeId: z.string().regex(uuidPattern),
  maskedUrl: z.string().min(1).max(512),
  hmacHeader: z.string().trim().min(1).max(120).optional(),
  hmacAlgorithm: z.literal("sha256"),
  hasHmacSecret: z.boolean(),
  relayRegistered: z.boolean(),
});

export interface WebhookTriggerInput {
  readonly kind: "webhook";
  readonly hmacHeader?: string | undefined;
  readonly hmacSecret?: string | undefined;
  readonly hmacAlgorithm?: "sha256" | undefined;
  readonly urlOrigin?: string | undefined;
}

export const webhookTriggerInputSchema: z.ZodType<WebhookTriggerInput> = z.object({
  kind: z.literal("webhook"),
  hmacHeader: z.string().trim().min(1).max(120).optional(),
  hmacSecret: z.string().min(1).max(512).optional(),
  hmacAlgorithm: z.literal("sha256").optional(),
  urlOrigin: z.string().url().max(256).optional(),
});

export type RoutineTrigger = ScheduleTrigger | ConditionTrigger | WebhookTrigger;
export const routineTriggerSchema: z.ZodType<RoutineTrigger> = z.union([
  scheduleTriggerSchema,
  conditionTriggerSchema,
  webhookTriggerSchema,
]);

export type RoutineTriggerInput = ScheduleTrigger | ConditionTrigger | WebhookTriggerInput;
export const routineTriggerInputSchema: z.ZodType<RoutineTriggerInput> = z.union([
  scheduleTriggerSchema,
  conditionTriggerSchema,
  webhookTriggerInputSchema,
]);

// ---- Condition State, Routine Summary & Output Records ----

export interface ConditionStateSnapshot {
  readonly state: ConditionStateKind;
  readonly baselineValue: number | null;
  readonly lastValue: number | null;
  readonly lastFingerprint: string | null;
  readonly lastCheckedAt: number | null;
  readonly triggeredAt: number | null;
  readonly rearmedAt: number | null;
  readonly consecutiveErrors: number;
  readonly lastError: string | null;
}

export const conditionStateSnapshotSchema: z.ZodType<ConditionStateSnapshot> = z.object({
  state: conditionStateKindSchema,
  baselineValue: z.number().finite().nullable(),
  lastValue: z.number().finite().nullable(),
  lastFingerprint: z.string().max(512).nullable(),
  lastCheckedAt: z.number().int().nullable(),
  triggeredAt: z.number().int().nullable(),
  rearmedAt: z.number().int().nullable(),
  consecutiveErrors: z.number().int().nonnegative(),
  lastError: z.string().max(1000).nullable(),
});

export interface RoutineSummary {
  readonly id: string;
  readonly environmentId: string;
  readonly botId: string;
  readonly name: string;
  readonly instructions: string;
  readonly trigger: RoutineTrigger;
  readonly modelSlot: RoutineModelSlot;
  readonly enabled: boolean;
  readonly cooldownMs: number;
  readonly lastNotifiedAt: number | null;
  readonly lastFiredAt: number | null;
  readonly nextRunAt: number | null;
  readonly version: number;
  readonly conditionState?: ConditionStateSnapshot | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export const routineSummarySchema: z.ZodType<RoutineSummary> = z.object({
  id: z.string().regex(routineIdPattern),
  environmentId: z.string().min(1).max(128),
  botId: z.string().regex(botIdPattern),
  name: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(4000),
  trigger: routineTriggerSchema,
  modelSlot: routineModelSlotSchema,
  enabled: z.boolean(),
  cooldownMs: z
    .number()
    .int()
    .nonnegative()
    .max(7 * 24 * 60 * 60 * 1000),
  lastNotifiedAt: z.number().int().nullable(),
  lastFiredAt: z.number().int().nullable(),
  nextRunAt: z.number().int().nullable(),
  version: z.number().int().positive(),
  conditionState: conditionStateSnapshotSchema.optional(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});

export interface RoutineOutputRecord {
  readonly id: string;
  readonly routineId: string;
  readonly botId: string;
  readonly turnId: string | null;
  readonly triggerKind: RoutineTriggerKind;
  readonly triggerSummary: string;
  readonly outputText: string;
  readonly modelSlot: RoutineModelSlot;
  readonly tainted: boolean;
  readonly pushSuppressedReason: "cooldown" | "bot_muted" | "paused" | null;
  readonly createdAt: number;
}

export const routineOutputRecordSchema: z.ZodType<RoutineOutputRecord> = z.object({
  id: z.string().min(1).max(128),
  routineId: z.string().regex(routineIdPattern),
  botId: z.string().regex(botIdPattern),
  turnId: z.string().min(1).max(128).nullable(),
  triggerKind: routineTriggerKindSchema,
  triggerSummary: z.string().max(1000),
  outputText: z.string().max(16_000),
  modelSlot: routineModelSlotSchema,
  tainted: z.boolean(),
  pushSuppressedReason: z.enum(["cooldown", "bot_muted", "paused"]).nullable(),
  createdAt: z.number().int(),
});

// ---- Conversational SettingsCard (`settingKind: "automation"`) ----

export interface AutomationSettingDetails {
  readonly proposalId: string;
  readonly action: RoutineProposalAction;
  readonly routineId?: string | undefined;
  readonly expectedVersion?: number | undefined;
  readonly name: string;
  readonly triggerKind: RoutineTriggerKind;
  readonly triggerSummary: string;
  readonly instructions: string;
  readonly modelSlot: RoutineModelSlot;
  readonly cooldownMs: number;
  readonly enabled?: boolean | undefined;
}

export const automationSettingDetailsSchema: z.ZodType<AutomationSettingDetails> = z.object({
  proposalId: z.string().min(1).max(128),
  action: z.enum(ROUTINE_PROPOSAL_ACTIONS),
  routineId: z.string().regex(routineIdPattern).optional(),
  expectedVersion: z.number().int().positive().optional(),
  name: z.string().min(1).max(120),
  triggerKind: routineTriggerKindSchema,
  triggerSummary: z.string().min(1).max(400),
  instructions: z.string().min(1).max(4000),
  modelSlot: routineModelSlotSchema,
  cooldownMs: z.number().int().nonnegative(),
  enabled: z.boolean().optional(),
});

export interface AutomationSettingCardPayload {
  readonly title: string;
  readonly prompt: string;
  readonly settingKind: "automation";
  readonly primaryLabel: string;
  readonly secondaryLabel: string;
  readonly details: Record<string, unknown>;
}

/** Build a `SettingDecisionPayload`-compatible payload for a Bot-proposed Routine mutation. */
export function buildAutomationSettingPayload(
  details: AutomationSettingDetails,
): AutomationSettingCardPayload {
  const actionTitle =
    details.action === "create"
      ? `Create routine: ${details.name}`
      : details.action === "delete"
        ? `Delete routine: ${details.name}`
        : details.action === "toggle"
          ? `${details.enabled ? "Enable" : "Disable"} routine: ${details.name}`
          : `Update routine: ${details.name}`;

  const primaryLabel =
    details.action === "create"
      ? "Create routine"
      : details.action === "delete"
        ? "Delete routine"
        : details.action === "toggle"
          ? details.enabled
            ? "Enable routine"
            : "Disable routine"
          : "Apply changes";

  const prompt =
    details.action === "create"
      ? `Confirm this ${details.triggerKind} automation to add it to Triggers and automations.`
      : details.action === "delete"
        ? `Confirm removing "${details.name}" from Triggers and automations.`
        : `Review and confirm the proposed update to "${details.name}".`;

  return {
    title: actionTitle.slice(0, 200),
    prompt,
    settingKind: "automation",
    primaryLabel,
    secondaryLabel: "Cancel",
    details: { ...details },
  };
}

// ---- API Request & Response Schemas ----

export interface ListRoutinesRequest {
  readonly botId?: string | undefined;
}
export const listRoutinesRequestSchema: z.ZodType<ListRoutinesRequest> = z.object({
  botId: z.string().regex(botIdPattern).optional(),
});

export interface ListRoutinesResponse {
  readonly routines: readonly RoutineSummary[];
  readonly notificationsMuted: boolean;
  readonly nextScheduledWakeAt: number | null;
}
export const listRoutinesResponseSchema: z.ZodType<ListRoutinesResponse> = z.object({
  routines: z.array(routineSummarySchema),
  notificationsMuted: z.boolean(),
  nextScheduledWakeAt: z.number().int().nullable(),
});

export interface GetRoutineRequest {
  readonly routineId: string;
}
export const getRoutineRequestSchema: z.ZodType<GetRoutineRequest> = z.object({
  routineId: z.string().regex(routineIdPattern),
});

export interface GetRoutineResponse {
  readonly routine: RoutineSummary;
  readonly outputs: readonly RoutineOutputRecord[];
}
export const getRoutineResponseSchema: z.ZodType<GetRoutineResponse> = z.object({
  routine: routineSummarySchema,
  outputs: z.array(routineOutputRecordSchema),
});

export interface CreateRoutineRequest {
  readonly botId: string;
  readonly name: string;
  readonly instructions: string;
  readonly trigger: RoutineTriggerInput;
  readonly modelSlot?: RoutineModelSlot | undefined;
  readonly enabled?: boolean | undefined;
  readonly cooldownMs?: number | undefined;
}
export const createRoutineRequestSchema: z.ZodType<CreateRoutineRequest> = z.object({
  botId: z.string().regex(botIdPattern),
  name: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(4000),
  trigger: routineTriggerInputSchema,
  modelSlot: routineModelSlotSchema.optional(),
  enabled: z.boolean().optional(),
  cooldownMs: z
    .number()
    .int()
    .nonnegative()
    .max(7 * 24 * 60 * 60 * 1000)
    .optional(),
});

export interface CreateRoutineResponse {
  readonly routine: RoutineSummary;
  /** Displayed ONCE on Webhook creation; never persisted or returned on subsequent reads. */
  readonly oneTimeWebhookUrl?: string | undefined;
}
export const createRoutineResponseSchema: z.ZodType<CreateRoutineResponse> = z.object({
  routine: routineSummarySchema,
  oneTimeWebhookUrl: z.string().url().max(512).optional(),
});

export interface UpdateRoutineRequest {
  readonly routineId: string;
  readonly expectedVersion?: number | undefined;
  readonly name?: string | undefined;
  readonly instructions?: string | undefined;
  readonly trigger?: RoutineTriggerInput | undefined;
  readonly modelSlot?: RoutineModelSlot | undefined;
  readonly enabled?: boolean | undefined;
  readonly cooldownMs?: number | undefined;
  readonly rotateWebhookToken?: boolean | undefined;
}
export const updateRoutineRequestSchema: z.ZodType<UpdateRoutineRequest> = z.object({
  routineId: z.string().regex(routineIdPattern),
  expectedVersion: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(120).optional(),
  instructions: z.string().trim().min(1).max(4000).optional(),
  trigger: routineTriggerInputSchema.optional(),
  modelSlot: routineModelSlotSchema.optional(),
  enabled: z.boolean().optional(),
  cooldownMs: z
    .number()
    .int()
    .nonnegative()
    .max(7 * 24 * 60 * 60 * 1000)
    .optional(),
  rotateWebhookToken: z.boolean().optional(),
});

export interface UpdateRoutineResponse {
  readonly routine: RoutineSummary;
  /** Returned ONCE only when `rotateWebhookToken` is true or converting trigger kind to `webhook`. */
  readonly oneTimeWebhookUrl?: string | undefined;
}
export const updateRoutineResponseSchema: z.ZodType<UpdateRoutineResponse> = z.object({
  routine: routineSummarySchema,
  oneTimeWebhookUrl: z.string().url().max(512).optional(),
});

export interface ToggleRoutineRequest {
  readonly routineId: string;
  readonly enabled: boolean;
  readonly expectedVersion?: number | undefined;
}
export const toggleRoutineRequestSchema: z.ZodType<ToggleRoutineRequest> = z.object({
  routineId: z.string().regex(routineIdPattern),
  enabled: z.boolean(),
  expectedVersion: z.number().int().positive().optional(),
});

export interface ToggleRoutineResponse {
  readonly routine: RoutineSummary;
}
export const toggleRoutineResponseSchema: z.ZodType<ToggleRoutineResponse> = z.object({
  routine: routineSummarySchema,
});

export interface DeleteRoutineRequest {
  readonly routineId: string;
  readonly expectedVersion?: number | undefined;
}
export const deleteRoutineRequestSchema: z.ZodType<DeleteRoutineRequest> = z.object({
  routineId: z.string().regex(routineIdPattern),
  expectedVersion: z.number().int().positive().optional(),
});

export interface DeleteRoutineResponse {
  readonly deleted: true;
  readonly routineId: string;
}
export const deleteRoutineResponseSchema: z.ZodType<DeleteRoutineResponse> = z.object({
  deleted: z.literal(true),
  routineId: z.string().regex(routineIdPattern),
});

export interface RunRoutineNowRequest {
  readonly routineId: string;
  readonly triggerSummary?: string | undefined;
}
export const runRoutineNowRequestSchema: z.ZodType<RunRoutineNowRequest> = z.object({
  routineId: z.string().regex(routineIdPattern),
  triggerSummary: z.string().trim().min(1).max(400).optional(),
});

export interface RunRoutineNowResponse {
  readonly executed: boolean;
  readonly queued: boolean;
  readonly turnId?: string | undefined;
  readonly output?: RoutineOutputRecord | undefined;
  readonly reason?: string | undefined;
}
export const runRoutineNowResponseSchema: z.ZodType<RunRoutineNowResponse> = z.object({
  executed: z.boolean(),
  queued: z.boolean(),
  turnId: z.string().min(1).max(128).optional(),
  output: routineOutputRecordSchema.optional(),
  reason: z.string().max(400).optional(),
});

export interface CheckConditionsRequest {
  readonly botId?: string | undefined;
  readonly routineId?: string | undefined;
  readonly force?: boolean | undefined;
}
export const checkConditionsRequestSchema: z.ZodType<CheckConditionsRequest> = z.object({
  botId: z.string().regex(botIdPattern).optional(),
  routineId: z.string().regex(routineIdPattern).optional(),
  force: z.boolean().optional(),
});

export interface ConditionCheckOutcome {
  readonly routineId: string;
  readonly state: ConditionStateKind;
  readonly fired: boolean;
  readonly rearmed: boolean;
  readonly value: number | null;
  readonly fingerprint: string | null;
  readonly error?: string | undefined;
}
export const conditionCheckOutcomeSchema: z.ZodType<ConditionCheckOutcome> = z.object({
  routineId: z.string().regex(routineIdPattern),
  state: conditionStateKindSchema,
  fired: z.boolean(),
  rearmed: z.boolean(),
  value: z.number().finite().nullable(),
  fingerprint: z.string().nullable(),
  error: z.string().max(1000).optional(),
});

export interface CheckConditionsResponse {
  readonly checked: readonly ConditionCheckOutcome[];
}
export const checkConditionsResponseSchema: z.ZodType<CheckConditionsResponse> = z.object({
  checked: z.array(conditionCheckOutcomeSchema),
});

export interface IngestSealedWebhookRequest {
  readonly delivery: z.infer<typeof sealedWebhookDeliverySchema>;
}
export const ingestSealedWebhookRequestSchema: z.ZodType<IngestSealedWebhookRequest> = z.object({
  delivery: sealedWebhookDeliverySchema,
});

export interface IngestSealedWebhookResponse {
  readonly outcome:
    | "processed"
    | "coalesced"
    | "duplicate"
    | "expired"
    | "rejected_hmac"
    | "ignored";
  readonly ack: boolean;
  readonly routineId?: string | undefined;
  readonly turnId?: string | undefined;
  readonly coalescedCount?: number | undefined;
}
export const ingestSealedWebhookResponseSchema: z.ZodType<IngestSealedWebhookResponse> = z.object({
  outcome: z.enum(["processed", "coalesced", "duplicate", "expired", "rejected_hmac", "ignored"]),
  ack: z.boolean(),
  routineId: z.string().regex(routineIdPattern).optional(),
  turnId: z.string().min(1).max(128).optional(),
  coalescedCount: z.number().int().positive().optional(),
});

export interface SetBotRoutineMuteRequest {
  readonly botId: string;
  readonly muted: boolean;
}
export const setBotRoutineMuteRequestSchema: z.ZodType<SetBotRoutineMuteRequest> = z.object({
  botId: z.string().regex(botIdPattern),
  muted: z.boolean(),
});

export interface SetBotRoutineMuteResponse {
  readonly botId: string;
  readonly notificationsMuted: boolean;
}
export const setBotRoutineMuteResponseSchema: z.ZodType<SetBotRoutineMuteResponse> = z.object({
  botId: z.string().regex(botIdPattern),
  notificationsMuted: z.boolean(),
});

export interface ClaimProposalWebhookUrlRequest {
  readonly cardId: string;
}
export const claimProposalWebhookUrlRequestSchema: z.ZodType<ClaimProposalWebhookUrlRequest> =
  z.object({
    cardId: z.string().min(1).max(128),
  });

export interface ClaimProposalWebhookUrlResponse {
  readonly oneTimeWebhookUrl: string | null;
  readonly routineId: string | null;
}
export const claimProposalWebhookUrlResponseSchema: z.ZodType<ClaimProposalWebhookUrlResponse> =
  z.object({
    oneTimeWebhookUrl: z.string().url().max(512).nullable(),
    routineId: z.string().regex(routineIdPattern).nullable(),
  });

// ---- Migration Bundle Contracts (Stage 6 SIGO-379 `BotMigrationBundle`) ----

export interface WebhookRouteMigrationRecord {
  readonly routeId: string;
  readonly tokenHash: string;
  readonly urlOrigin: string;
  readonly hmacHeader?: string | undefined;
  readonly hmacAlgorithm: "sha256";
  readonly hmacSecret?: string | undefined;
}
export const webhookRouteMigrationRecordSchema: z.ZodType<WebhookRouteMigrationRecord> = z.object({
  routeId: z.string().regex(uuidPattern),
  tokenHash: z.string().regex(sha256HexPattern),
  urlOrigin: z.string().url().max(256),
  hmacHeader: z.string().trim().min(1).max(120).optional(),
  hmacAlgorithm: z.literal("sha256"),
  hmacSecret: z.string().min(1).max(512).optional(),
});

export interface RoutineMigrationEntry {
  readonly id: string;
  readonly name: string;
  readonly instructions: string;
  readonly trigger: RoutineTrigger;
  readonly modelSlot: RoutineModelSlot;
  readonly enabled: boolean;
  readonly cooldownMs: number;
  readonly webhookRoute?: WebhookRouteMigrationRecord | undefined;
}
export const routineMigrationEntrySchema: z.ZodType<RoutineMigrationEntry> = z.object({
  id: z.string().regex(routineIdPattern),
  name: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(4000),
  trigger: routineTriggerSchema,
  modelSlot: routineModelSlotSchema,
  enabled: z.boolean(),
  cooldownMs: z.number().int().nonnegative(),
  webhookRoute: webhookRouteMigrationRecordSchema.optional(),
});

export interface BotRoutinesMigrationBundle {
  readonly version: 1;
  readonly botId: string;
  readonly notificationsMuted: boolean;
  readonly routines: readonly RoutineMigrationEntry[];
}
export const botRoutinesMigrationBundleSchema: z.ZodType<BotRoutinesMigrationBundle> = z.object({
  version: z.literal(1),
  botId: z.string().regex(botIdPattern),
  notificationsMuted: z.boolean(),
  routines: z.array(routineMigrationEntrySchema),
});

export interface RepointWebhookTarget {
  readonly routeId: string;
  readonly routineId: string;
  readonly botId: string;
  readonly targetEnvironmentId: string;
  readonly targetIngressPublicKey: string;
}

// ---- Pure Contract Helpers ----

/** Build the public `hooks.<service>` origin for Webhook Routines from a Relay service URL. */
export function buildWebhookHooksOrigin(serviceOrigin?: string): string {
  if (!serviceOrigin) return "https://hooks.sigo.sh";
  try {
    const url = new URL(serviceOrigin);
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      return url.origin;
    }
    if (url.hostname.startsWith("hooks.")) {
      return url.origin;
    }
    const baseHost = url.host.replace(/^(?:relay|api)\./, "");
    return `${url.protocol}//hooks.${baseHost}`;
  } catch {
    return "https://hooks.sigo.sh";
  }
}

/** Construct the one-time full Webhook URL (`hooks.<service>/wh/<token>`). */
export function buildWebhookIngressUrl(origin: string, rawToken: string): string {
  const base = origin.endsWith("/") ? origin.slice(0, -1) : origin;
  return `${base}/wh/${rawToken}`;
}

/** Construct the permanent masked Webhook URL displayed everywhere after initial creation. */
export function buildMaskedWebhookUrl(origin: string): string {
  const base = origin.endsWith("/") ? origin.slice(0, -1) : origin;
  return `${base}/wh/••••••••`;
}

const WEBHOOK_URL_PATTERN = /\bhttps?:\/\/[^\s"'<>]+\/wh\/[A-Za-z0-9_-]{12,}/gi;
const WEBHOOK_PATH_PATTERN = /(^|[\s"'`(])\/wh\/[A-Za-z0-9_-]{12,}/g;
const RAW_WEBHOOK_TOKEN_PATTERN = /\bwh_[A-Za-z0-9_-]{16,}\b/g;

/**
 * Scrub accidentally pasted Webhook URLs or raw `wh_*` tokens from chat text
 * so secrets are never echoed in `BotConversation` or forwarded to an LLM.
 */
export function scrubWebhookTokens(text: string): {
  readonly scrubbedText: string;
  readonly redactedCount: number;
} {
  let redactedCount = 0;
  let result = text.replace(WEBHOOK_URL_PATTERN, () => {
    redactedCount += 1;
    return "[redacted webhook URL]";
  });
  result = result.replace(WEBHOOK_PATH_PATTERN, (_match, prefix: string) => {
    redactedCount += 1;
    return `${prefix}[redacted webhook path]`;
  });
  result = result.replace(RAW_WEBHOOK_TOKEN_PATTERN, () => {
    redactedCount += 1;
    return "[redacted webhook token]";
  });
  return { scrubbedText: result, redactedCount };
}

/** Format a concise human-readable description of a Routine's Trigger. */
export function formatTriggerSummary(trigger: RoutineTrigger | RoutineTriggerInput): string {
  if (trigger.kind === "schedule") {
    if (trigger.scheduleKind === "cron" && trigger.cron) {
      return `Cron ${trigger.cron}${trigger.timezone && trigger.timezone !== "UTC" ? ` (${trigger.timezone})` : " (UTC)"}`;
    }
    const ms = trigger.intervalMs ?? 3_600_000;
    if (ms >= 86_400_000 && ms % 86_400_000 === 0) {
      const days = ms / 86_400_000;
      return days === 1 ? "Every day" : `Every ${days} days`;
    }
    if (ms >= 3_600_000 && ms % 3_600_000 === 0) {
      const hours = ms / 3_600_000;
      return hours === 1 ? "Every hour" : `Every ${hours} hours`;
    }
    if (ms >= 60_000 && ms % 60_000 === 0) {
      const minutes = ms / 60_000;
      return minutes === 1 ? "Every minute" : `Every ${minutes} min`;
    }
    return `Every ${Math.max(1, Math.round(ms / 1000))}s`;
  }
  if (trigger.kind === "condition") {
    const opLabel =
      trigger.operator === "gt"
        ? ">"
        : trigger.operator === "gte"
          ? ">="
          : trigger.operator === "lt"
            ? "<"
            : trigger.operator === "lte"
              ? "<="
              : trigger.operator === "increased"
                ? "+="
                : "changed";
    const sourceLabel =
      trigger.source.sourceKind === "repository"
        ? `repo ${trigger.source.metric}`
        : `${trigger.source.toolName} (${trigger.source.metric})`;
    if (trigger.operator === "changed") {
      return `${sourceLabel} changes`;
    }
    return `${sourceLabel} ${opLabel} ${trigger.threshold ?? 0}`;
  }
  const hmacNote =
    "hasHmacSecret" in trigger
      ? trigger.hasHmacSecret
        ? " · HMAC verified"
        : ""
      : trigger.hmacSecret
        ? " · HMAC verified"
        : "";
  const urlPreview = "maskedUrl" in trigger ? trigger.maskedUrl : "Sealed inbound URL";
  return `${urlPreview}${hmacNote}`;
}

/** Format a push Cooldown duration into a compact label. */
export function formatCooldownLabel(cooldownMs: number): string {
  if (cooldownMs <= 0) return "Off";
  if (cooldownMs >= 3_600_000 && cooldownMs % 3_600_000 === 0) {
    return `${cooldownMs / 3_600_000}h cooldown`;
  }
  if (cooldownMs >= 60_000) {
    return `${Math.round(cooldownMs / 60_000)}m cooldown`;
  }
  return `${Math.max(1, Math.round(cooldownMs / 1000))}s cooldown`;
}
