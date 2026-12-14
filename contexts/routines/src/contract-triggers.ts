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

export const botIdPattern: RegExp = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;
export const routineIdPattern: RegExp = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;
export const uuidPattern: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const sha256HexPattern: RegExp = /^[0-9a-f]{64}$/;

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
