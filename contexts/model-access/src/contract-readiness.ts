import { z } from "zod";

import { cliSubscriptionKindSchema, type CliSubscriptionKind } from "./contract-core.ts";

/**
 * Model readiness (ADR-0057, design decision 0122): whether a Bot model can answer on the Bot's
 * environment right now. `credential_rejected` is the credential-invalid state of an API key or
 * custom endpoint (UI label `Key rejected`).
 */
export const MODEL_READINESS_STATES = [
  "ready",
  "no_model",
  "not_found",
  "sign_in_required",
  "limit_reached",
  "credential_rejected",
] as const;
export type ModelReadinessState = (typeof MODEL_READINESS_STATES)[number];
export const modelReadinessStateSchema: z.ZodType<ModelReadinessState> =
  z.enum(MODEL_READINESS_STATES);

/** The one machine-readable action that fixes a readiness that is not `ready`. */
export type ModelReadinessFix =
  | { readonly kind: "open_model_settings" }
  | {
      readonly kind: "install";
      readonly codingPlan: CliSubscriptionKind;
      readonly command?: string | undefined;
      readonly guideUrl: string;
    }
  | { readonly kind: "sign_in"; readonly codingPlan: CliSubscriptionKind; readonly command: string }
  | { readonly kind: "wait_for_reset"; readonly resetsAt: number | null }
  | { readonly kind: "replace_key"; readonly credentialId?: string | undefined }
  | {
      readonly kind: "add_credit";
      readonly credentialId?: string | undefined;
      readonly providerName?: string | undefined;
      readonly billingUrl?: string | undefined;
    };

export const modelReadinessFixSchema: z.ZodType<ModelReadinessFix> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("open_model_settings") }),
  z.object({
    kind: z.literal("install"),
    codingPlan: cliSubscriptionKindSchema,
    command: z.string().min(1).max(200).optional(),
    guideUrl: z.string().url().max(400),
  }),
  z.object({
    kind: z.literal("sign_in"),
    codingPlan: cliSubscriptionKindSchema,
    command: z.string().min(1).max(200),
  }),
  z.object({ kind: z.literal("wait_for_reset"), resetsAt: z.number().int().nullable() }),
  z.object({ kind: z.literal("replace_key"), credentialId: z.string().min(1).max(128).optional() }),
  z.object({
    kind: z.literal("add_credit"),
    credentialId: z.string().min(1).max(128).optional(),
    providerName: z.string().min(1).max(120).optional(),
    billingUrl: z.string().url().max(400).optional(),
  }),
]);

export interface ModelReadiness {
  readonly state: ModelReadinessState;
  /** The coding plan the selection uses, when it is one. */
  readonly codingPlan?: CliSubscriptionKind | undefined;
  /** The saved API key or custom endpoint the selection uses, when it is one. */
  readonly credentialId?: string | undefined;
  /** `null` exactly when `state` is `ready`. */
  readonly fix: ModelReadinessFix | null;
  /** When host runtime discovery last ran on the environment (epoch ms), or null before it ran. */
  readonly checkedAt: number | null;
}

export const modelReadinessSchema: z.ZodType<ModelReadiness> = z.object({
  state: modelReadinessStateSchema,
  codingPlan: cliSubscriptionKindSchema.optional(),
  credentialId: z.string().min(1).max(128).optional(),
  fix: modelReadinessFixSchema.nullable(),
  checkedAt: z.number().int().nullable(),
});

/** Readiness of one coding plan on the environment, as Bot settings lists it. */
export interface CodingPlanReadiness {
  readonly codingPlan: CliSubscriptionKind;
  readonly displayName: string;
  readonly readiness: ModelReadiness;
}

export const codingPlanReadinessSchema: z.ZodType<CodingPlanReadiness> = z.object({
  codingPlan: cliSubscriptionKindSchema,
  displayName: z.string().min(1).max(80),
  readiness: modelReadinessSchema,
});

/** How to install and sign in to each coding plan's agent (fix actions of Model readiness). */
export const CODING_PLAN_SETUP: Readonly<
  Record<
    CliSubscriptionKind,
    {
      readonly displayName: string;
      readonly installCommand?: string;
      readonly installGuideUrl: string;
      readonly signInCommand: string;
    }
  >
> = {
  "claude-code": {
    displayName: "Claude Code",
    installCommand: "npm install -g @anthropic-ai/claude-code",
    installGuideUrl: "https://docs.anthropic.com/en/docs/claude-code/setup",
    signInCommand: "claude auth login",
  },
  codex: {
    displayName: "Codex",
    installCommand: "npm install -g @openai/codex",
    installGuideUrl: "https://developers.openai.com/codex/cli",
    signInCommand: "codex login",
  },
  antigravity: {
    displayName: "Antigravity",
    installGuideUrl: "https://antigravity.google/download",
    signInCommand: "agy login",
  },
};

/** Environment-scoped rolling quota window status shared across Bots on the same subscription. */
export const QUOTA_WINDOW_STATUSES = ["ok", "exhausted"] as const;
export type QuotaWindowStatus = (typeof QUOTA_WINDOW_STATUSES)[number];
export const quotaWindowStatusSchema: z.ZodType<QuotaWindowStatus> = z.enum(QUOTA_WINDOW_STATUSES);

export interface QuotaWindowState {
  readonly subscriptionKey: string;
  readonly environmentId: string;
  readonly status: QuotaWindowStatus;
  readonly exhaustedAt: number | null;
  readonly resetsAt: number | null;
  readonly probeCount: number;
  readonly reason: string | null;
  readonly affectedBotIds: readonly string[];
  readonly queuedCount: number;
  readonly updatedAt: number;
}

export const quotaWindowStateSchema: z.ZodType<QuotaWindowState> = z.object({
  subscriptionKey: z.string().min(1).max(128),
  environmentId: z.string().min(1).max(128),
  status: quotaWindowStatusSchema,
  exhaustedAt: z.number().int().nullable(),
  resetsAt: z.number().int().nullable(),
  probeCount: z.number().int().nonnegative(),
  reason: z.string().max(600).nullable(),
  affectedBotIds: z.array(z.string().min(1).max(128)),
  queuedCount: z.number().int().nonnegative(),
  updatedAt: z.number().int(),
});

/** Single coalesced event row keyed by `(subscriptionKey, targetKey, source, entityKey)`. */
export interface CoalescedQuotaEvent {
  readonly id: string;
  readonly subscriptionKey: string;
  readonly targetKey: string;
  readonly botId: string;
  readonly taskId?: string | undefined;
  readonly routineId?: string | undefined;
  readonly source: string;
  readonly entityKey: string;
  readonly latestPayload: Record<string, unknown>;
  readonly eventCount: number;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
}

export const coalescedQuotaEventSchema: z.ZodType<CoalescedQuotaEvent> = z.object({
  id: z.string().min(1).max(128),
  subscriptionKey: z.string().min(1).max(128),
  targetKey: z.string().min(1).max(256),
  botId: z.string().min(1).max(128),
  taskId: z.string().min(1).max(128).optional(),
  routineId: z.string().min(1).max(128).optional(),
  source: z.string().min(1).max(120),
  entityKey: z.string().min(1).max(256),
  latestPayload: z.record(z.string(), z.unknown()),
  eventCount: z.number().int().positive(),
  firstSeenAt: z.number().int(),
  lastSeenAt: z.number().int(),
});

/** Consolidated batch delivered to wake at most one `BotTurn` per target when quota resets. */
export interface ConsolidatedWakeBatch {
  readonly subscriptionKey: string;
  readonly targetKey: string;
  readonly botId: string;
  readonly taskId?: string | undefined;
  readonly routineId?: string | undefined;
  readonly events: readonly CoalescedQuotaEvent[];
  readonly totalEventCount: number;
  readonly resumedAt: number;
}
