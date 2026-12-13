import { z } from "zod";

import {
  type ByokProviderId,
  byokProviderIdSchema,
  CLI_SUBSCRIPTION_KINDS,
  type CliBrainAdapterKind,
  type CliSubscriptionKind,
  cliSubscriptionKindSchema,
  type CoalescedQuotaEvent,
  coalescedQuotaEventSchema,
  type CodingCliChoice,
  codingCliChoiceSchema,
  type CodingPlanReadiness,
  codingPlanReadinessSchema,
  type DetectedCliAgent,
  detectedCliAgentSchema,
  type ModelCredentialSummary,
  modelCredentialSummarySchema,
  type ModelReadiness,
  modelReadinessSchema,
  type ModelSlotConfig,
  modelSlotConfigSchema,
  type ModelSlotTarget,
  modelSlotTargetSchema,
  type QuotaWindowState,
  quotaWindowStateSchema,
} from "./contract-types.ts";

// ---- Request & Response Wire Schemas ----

export interface ModelAccessOverviewRequest {
  readonly botId?: string | undefined;
}

export const modelAccessOverviewRequestSchema: z.ZodType<ModelAccessOverviewRequest> = z.object({
  botId: z.string().min(1).max(128).optional(),
});

export interface ModelAccessOverviewResponse {
  readonly environmentId: string;
  readonly credentials: readonly ModelCredentialSummary[];
  readonly detectedClis: readonly DetectedCliAgent[];
  /** Readiness of every coding plan on this environment. */
  readonly codingPlans: readonly CodingPlanReadiness[];
  /** The requested Bot's model selection; absent when it has none or no Bot was requested. */
  readonly botModel?: ModelSlotConfig | undefined;
  /** The requested Bot's Model readiness; absent when no Bot was requested. */
  readonly readiness?: ModelReadiness | undefined;
  readonly quotaWindows: readonly QuotaWindowState[];
}

export const modelAccessOverviewResponseSchema: z.ZodType<ModelAccessOverviewResponse> = z.object({
  environmentId: z.string().min(1).max(128),
  credentials: z.array(modelCredentialSummarySchema),
  detectedClis: z.array(detectedCliAgentSchema),
  codingPlans: z.array(codingPlanReadinessSchema),
  botModel: modelSlotConfigSchema.optional(),
  readiness: modelReadinessSchema.optional(),
  quotaWindows: z.array(quotaWindowStateSchema),
});

export interface DetectCliAgentsResponse {
  readonly detectedClis: readonly DetectedCliAgent[];
  readonly recommendedCodingCli: CodingCliChoice;
}

export const detectCliAgentsResponseSchema: z.ZodType<DetectCliAgentsResponse> = z.object({
  detectedClis: z.array(detectedCliAgentSchema),
  recommendedCodingCli: codingCliChoiceSchema,
});

/** Open a terminal on the environment running a coding plan's own login command (ADR-0057, decision 0122). */
export interface StartCodingPlanSignInRequest {
  readonly codingPlan: CliSubscriptionKind;
}

export const startCodingPlanSignInRequestSchema: z.ZodType<StartCodingPlanSignInRequest> = z.object(
  { codingPlan: cliSubscriptionKindSchema },
);

/**
 * The sign-in terminal, which herdr-core owns: clients open it like any other terminal. When it exits, the
 * environment runs host runtime discovery again and pushes the new Model readiness.
 */
export interface StartCodingPlanSignInResponse {
  readonly terminal: { readonly coreId: string; readonly address: string };
  /** The login command as the person would type it, for example `codex login`. */
  readonly command: string;
}

export const startCodingPlanSignInResponseSchema: z.ZodType<StartCodingPlanSignInResponse> =
  z.object({
    terminal: z.object({
      coreId: z.string().min(1).max(256),
      address: z.string().min(1).max(256),
    }),
    command: z.string().min(1).max(256),
  });

export interface UpsertModelCredentialRequest {
  readonly id?: string | undefined;
  readonly label: string;
  readonly provider: ByokProviderId;
  readonly mode: "byok_api" | "custom_https";
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly modelId: string;
}

export const upsertModelCredentialRequestSchema: z.ZodType<UpsertModelCredentialRequest> = z.object(
  {
    id: z.string().min(1).max(128).optional(),
    label: z.string().trim().min(1).max(120),
    provider: byokProviderIdSchema,
    mode: z.enum(["byok_api", "custom_https"]),
    apiKey: z.string().trim().min(1).max(4096),
    baseUrl: z.string().trim().min(1).max(2048).optional(),
    modelId: z.string().trim().min(1).max(200),
  },
);

export interface UpsertModelCredentialResponse {
  readonly credential: ModelCredentialSummary;
}

export const upsertModelCredentialResponseSchema: z.ZodType<UpsertModelCredentialResponse> =
  z.object({
    credential: modelCredentialSummarySchema,
  });

export interface DeleteModelCredentialRequest {
  readonly credentialId: string;
}

export const deleteModelCredentialRequestSchema: z.ZodType<DeleteModelCredentialRequest> = z.object(
  {
    credentialId: z.string().min(1).max(128),
  },
);

export interface DeleteModelCredentialResponse {
  readonly deleted: true;
  readonly credentialId: string;
}

export const deleteModelCredentialResponseSchema: z.ZodType<DeleteModelCredentialResponse> =
  z.object({
    deleted: z.literal(true),
    credentialId: z.string().min(1).max(128),
  });

/**
 * Save a Bot's model selection. A selection that is not ready is still saved; its readiness then
 * shows the fix. Without a saved selection, `brain` is required and `routineCheap` follows it.
 */
export interface UpdateModelSlotsRequest {
  readonly botId: string;
  readonly brain?: ModelSlotTarget | undefined;
  readonly routineCheap?: ModelSlotTarget | undefined;
}

export const updateModelSlotsRequestSchema: z.ZodType<UpdateModelSlotsRequest> = z.object({
  botId: z.string().min(1).max(128),
  brain: modelSlotTargetSchema.optional(),
  routineCheap: modelSlotTargetSchema.optional(),
});

export interface UpdateModelSlotsResponse {
  readonly slots: ModelSlotConfig;
  readonly readiness: ModelReadiness;
}

export const updateModelSlotsResponseSchema: z.ZodType<UpdateModelSlotsResponse> = z.object({
  slots: modelSlotConfigSchema,
  readiness: modelReadinessSchema,
});

export interface GetQuotaResponse {
  readonly windows: readonly QuotaWindowState[];
  readonly queuedEvents: readonly CoalescedQuotaEvent[];
  readonly nextWakeAt: number | null;
}

export const getQuotaResponseSchema: z.ZodType<GetQuotaResponse> = z.object({
  windows: z.array(quotaWindowStateSchema),
  queuedEvents: z.array(coalescedQuotaEventSchema),
  nextWakeAt: z.number().int().nullable(),
});

export interface ReportQuotaRequest {
  readonly subscriptionKey: string;
  readonly resetsAt?: number | undefined;
  readonly reason: string;
  readonly affectedBotIds?: readonly string[] | undefined;
}

export const reportQuotaRequestSchema: z.ZodType<ReportQuotaRequest> = z.object({
  subscriptionKey: z.string().trim().min(1).max(128),
  resetsAt: z.number().int().positive().optional(),
  reason: z.string().trim().min(1).max(600),
  affectedBotIds: z.array(z.string().min(1).max(128)).max(200).optional(),
});

export interface ReportQuotaResponse {
  readonly window: QuotaWindowState;
}

export const reportQuotaResponseSchema: z.ZodType<ReportQuotaResponse> = z.object({
  window: quotaWindowStateSchema,
});

export interface ClearQuotaRequest {
  readonly subscriptionKey: string;
}

export const clearQuotaRequestSchema: z.ZodType<ClearQuotaRequest> = z.object({
  subscriptionKey: z.string().trim().min(1).max(128),
});

export interface ClearQuotaResponse {
  readonly window: QuotaWindowState;
  readonly flushedBatches: number;
}

export const clearQuotaResponseSchema: z.ZodType<ClearQuotaResponse> = z.object({
  window: quotaWindowStateSchema,
  flushedBatches: z.number().int().nonnegative(),
});

// ---- Pure Helpers ----

/** Return a safe non-secret hint for an API key without leaking its middle characters. */
export function maskApiKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}...${trimmed.slice(-2)}`;
  }
  const prefix = trimmed.slice(0, Math.min(4, trimmed.length - 4));
  const suffix = trimmed.slice(-4);
  return `${prefix}...${suffix}`;
}

/** Build the canonical environment-scoped subscription quota key for a personal CLI subscription. */
export function subscriptionKeyForCli(cliKind: CliSubscriptionKind): string {
  return `cli:${cliKind}`;
}

/** Map a personal subscription CLI kind to its quarantined brain adapter identifier. */
export function brainAdapterForCliKind(cliKind: CliSubscriptionKind): CliBrainAdapterKind {
  switch (cliKind) {
    case "claude-code":
      return "claude-agent-sdk";
    case "codex":
      return "codex-app-server";
    case "antigravity":
      return "antigravity-acp";
  }
}

/** Model ID a coding plan Bot model records; the coding agent runs its own default model. */
export const CODING_PLAN_MODEL_IDS: Readonly<Record<CliSubscriptionKind, string>> = {
  "claude-code": "claude-sonnet-4-5",
  codex: "gpt-5-codex",
  antigravity: "antigravity-pro",
};

/** The Bot model target that selects a coding plan. */
export function codingPlanTarget(codingPlan: CliSubscriptionKind): ModelSlotTarget {
  return {
    mode: "subscription_cli",
    provider: brainAdapterForCliKind(codingPlan),
    modelId: CODING_PLAN_MODEL_IDS[codingPlan],
    cliKind: codingPlan,
  };
}

/**
 * The coding plan a new Bot gets (ADR-0057, decision 0122): the first `Ready` one in the order
 * Claude Code, Codex, Antigravity, or `undefined` when none is ready (the Bot has `No model`).
 */
export function autoPickedCodingPlan(
  codingPlans: readonly CodingPlanReadiness[],
): CodingPlanReadiness | undefined {
  return CLI_SUBSCRIPTION_KINDS.map((kind) =>
    codingPlans.find((plan) => plan.codingPlan === kind),
  ).find((plan) => plan?.readiness.state === "ready");
}

/** Map a brain adapter identifier back to its canonical CLI subscription kind. */
export function cliKindForBrainAdapter(adapter: CliBrainAdapterKind): CliSubscriptionKind {
  switch (adapter) {
    case "claude-agent-sdk":
      return "claude-code";
    case "codex-app-server":
      return "codex";
    case "antigravity-acp":
      return "antigravity";
  }
}

/** Build a human-readable relative quota reset label for Bot settings and banners. */
export function formatQuotaResetSummary(resetsAt: number | null, now: number = Date.now()): string {
  if (resetsAt === null) return "Resuming automatically when quota resets";
  const remainingMs = resetsAt - now;
  if (remainingMs <= 0) return "Resetting now";
  const minutes = Math.ceil(remainingMs / 60_000);
  if (minutes < 60) return `Resumes in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  return remMin > 0 ? `Resumes in ${hours} h ${remMin} min` : `Resumes in ${hours} h`;
}

/** Pick the highest-priority locally detected coding CLI for `DeskBotNew` defaults. */
export function pickRecommendedCodingCli(
  detectedClis: readonly DetectedCliAgent[],
): CodingCliChoice {
  const detected = detectedClis.find((agent) => agent.detected);
  if (detected) return detected.id;
  return "claude-code";
}

export {
  AGENT_LIMIT_AGENTS,
  AGENT_LIMIT_FILES_SCRIPT,
  AGENT_LIMIT_WINDOW_KINDS,
  AGENT_LIMITS_PATH,
  AGY_USAGE_COMMAND,
  agentLimitAgentSchema,
  agentLimitReadingSchema,
  agentLimitsRequestSchema,
  agentLimitsResponseSchema,
  readAgentLimitFiles,
  readAgyUsage,
  usedUpUntil,
  withBotExhaustion,
  withResets,
  type AgentLimitAgent,
  type AgentLimitReading,
  type AgentLimitsRequest,
  type AgentLimitsResponse,
  type AgentLimitWindow,
  type AgentLimitWindowKind,
} from "./agent-limits.ts";
export {
  CLAUDE_SETTINGS_SCRIPT,
  claudeArgsFromSettings,
  claudeLaunchArgs,
  userClaudeStatusLine,
  type ClaudeStatusLine,
} from "./claude-status-line.ts";
