import { z } from "zod";

import {
  BYOK_PROVIDER_IDS,
  LISTED_MODEL_PROVIDER_IDS,
  MODEL_PROVIDERS,
  MODEL_PROVIDER_BY_ID,
  MODEL_PROVIDER_PROTOCOLS,
  PROVIDER_ENDPOINT_REGIONS,
  byokProviderIdSchema,
  detectProviderFromApiKey,
  findCuratedModel,
  getModelProvider,
  getModelProviderLabel,
  getProviderEndpoint,
  getRecommendedModelId,
  listedModelProviderIdSchema,
  modelProviderProtocolSchema,
  providerEndpointRegionSchema,
  type ByokProviderId,
  type CuratedModelDefinition,
  type ListedModelProviderId,
  type ModelProviderDefinition,
  type ModelProviderEndpoint,
  type ModelProviderProtocol,
  type ProviderEndpointRegion,
} from "./provider-registry.ts";

/** Migration namespace for the `@sigo/model-access` bounded context (ADR-0031). */
export const MODEL_ACCESS_NAMESPACE = "model-access" as const;

/** Required SQLite table/index/trigger prefix for `@sigo/model-access` in `bots.sqlite`. */
export const MODEL_ACCESS_TABLE_PREFIX = "model_" as const;

/** Host daemon HTTP API paths for `@sigo/model-access` (POST-only per ADR-0014). */
export const MODEL_ACCESS_API_PATHS: {
  readonly overview: "/api/models/overview";
  readonly detectCli: "/api/models/cli/detect";
  readonly connectCredential: "/api/models/credentials/connect";
  // Custom endpoint (SIGO-806)
  readonly discoverCustomModels: "/api/models/custom/models";
  readonly connectCustomEndpoint: "/api/models/credentials/connect-custom";
  // Credential management (SIGO-805)
  readonly replaceCredential: "/api/models/credentials/replace";
  readonly recheckCredential: "/api/models/credentials/recheck";
  readonly disconnectCredential: "/api/models/credentials/disconnect";
  readonly getCredentialBalance: "/api/models/credentials/balance";
  readonly upsertCredential: "/api/models/credentials/upsert";
  readonly deleteCredential: "/api/models/credentials/delete";
  readonly updateSlots: "/api/models/slots/update";
  readonly getQuota: "/api/models/quota";
  readonly reportQuota: "/api/models/quota/report";
  readonly clearQuota: "/api/models/quota/clear";
  readonly signIn: "/api/models/sign-in";
} = {
  overview: "/api/models/overview",
  detectCli: "/api/models/cli/detect",
  connectCredential: "/api/models/credentials/connect",
  // Custom endpoint (SIGO-806)
  discoverCustomModels: "/api/models/custom/models",
  connectCustomEndpoint: "/api/models/credentials/connect-custom",
  // Credential management (SIGO-805)
  replaceCredential: "/api/models/credentials/replace",
  recheckCredential: "/api/models/credentials/recheck",
  disconnectCredential: "/api/models/credentials/disconnect",
  getCredentialBalance: "/api/models/credentials/balance",
  upsertCredential: "/api/models/credentials/upsert",
  deleteCredential: "/api/models/credentials/delete",
  updateSlots: "/api/models/slots/update",
  getQuota: "/api/models/quota",
  reportQuota: "/api/models/quota/report",
  clearQuota: "/api/models/quota/clear",
  signIn: "/api/models/sign-in",
};

/**
 * Orthogonal model billing/access modes (ADR-0032); never silently fall back across modes. A Sigo
 * hosted mode returns with the Free model (ADR-0057), not before.
 */
export const MODEL_ACCESS_MODES = ["subscription_cli", "byok_api", "custom_https"] as const;
export type ModelAccessMode = (typeof MODEL_ACCESS_MODES)[number];
export const modelAccessModeSchema: z.ZodType<ModelAccessMode> = z.enum(MODEL_ACCESS_MODES);

/** Locally installed personal subscription coding CLIs detected by Host daemon. */
export const CLI_SUBSCRIPTION_KINDS = ["claude-code", "codex", "antigravity"] as const;
export type CliSubscriptionKind = (typeof CLI_SUBSCRIPTION_KINDS)[number];
export const cliSubscriptionKindSchema: z.ZodType<CliSubscriptionKind> =
  z.enum(CLI_SUBSCRIPTION_KINDS);

/** Brain-path subscription CLI adapter identifiers quarantined inside `@sigo/pi-brain-adapter`. */
export const CLI_BRAIN_ADAPTER_KINDS = [
  "claude-agent-sdk",
  "codex-app-server",
  "antigravity-acp",
] as const;
export type CliBrainAdapterKind = (typeof CLI_BRAIN_ADAPTER_KINDS)[number];
export const cliBrainAdapterKindSchema: z.ZodType<CliBrainAdapterKind> =
  z.enum(CLI_BRAIN_ADAPTER_KINDS);

/** Coding CLI choices for default coding-session execution. */
export const CODING_CLI_CHOICES = ["claude-code", "codex", "antigravity", "opencode"] as const;
export type CodingCliChoice = (typeof CODING_CLI_CHOICES)[number];
export const codingCliChoiceSchema: z.ZodType<CodingCliChoice> = z.enum(CODING_CLI_CHOICES);

export {
  BYOK_PROVIDER_IDS,
  LISTED_MODEL_PROVIDER_IDS,
  MODEL_PROVIDERS,
  MODEL_PROVIDER_BY_ID,
  MODEL_PROVIDER_PROTOCOLS,
  PROVIDER_ENDPOINT_REGIONS,
  byokProviderIdSchema,
  detectProviderFromApiKey,
  findCuratedModel,
  getModelProvider,
  getModelProviderLabel,
  getProviderEndpoint,
  getRecommendedModelId,
  listedModelProviderIdSchema,
  modelProviderProtocolSchema,
  providerEndpointRegionSchema,
  type ByokProviderId,
  type CuratedModelDefinition,
  type ListedModelProviderId,
  type ModelProviderDefinition,
  type ModelProviderEndpoint,
  type ModelProviderProtocol,
  type ProviderEndpointRegion,
};

/** Verification and runtime health status of a stored model credential (ADR-0070). */
export const MODEL_CREDENTIAL_STATUSES = [
  "ok",
  "unverified",
  "invalid_key",
  "out_of_credit",
] as const;
export type ModelCredentialStatus = (typeof MODEL_CREDENTIAL_STATUSES)[number];
export const modelCredentialStatusSchema: z.ZodType<ModelCredentialStatus> =
  z.enum(MODEL_CREDENTIAL_STATUSES);

/** Normalized failure codes returned when verifying a provider API key before saving (ADR-0070). */
export const PROVIDER_PROBE_ERROR_CODES = [
  "invalid_key",
  "out_of_credit",
  "rate_limited",
  "model_unavailable",
  "tool_unsupported",
  "network_error",
] as const;
export type ProviderProbeErrorCode = (typeof PROVIDER_PROBE_ERROR_CODES)[number];
export const providerProbeErrorCodeSchema: z.ZodType<ProviderProbeErrorCode> = z.enum(
  PROVIDER_PROBE_ERROR_CODES,
);

/** Model slot types consumed by Bot brain turns and Stage 5 Routine cheap condition checks. */
export const MODEL_SLOT_KINDS = ["brain", "routineCheap"] as const;
export type ModelSlotKind = (typeof MODEL_SLOT_KINDS)[number];
export const modelSlotKindSchema: z.ZodType<ModelSlotKind> = z.enum(MODEL_SLOT_KINDS);

/** Stable normalized model error classifications. */
export const NORMALIZED_MODEL_ERROR_KINDS = [
  "quota_exhausted",
  "auth_failed",
  "billing_disabled",
  "endpoint_rejected",
  "endpoint_redirect_rejected",
  "tool_probe_failed",
  "circuit_open",
  "rate_limited",
  "credential_missing",
  "cli_unavailable",
  "transient",
  "invalid_request",
  "no_model",
  "sign_in_required",
] as const;
export type NormalizedModelErrorKind = (typeof NORMALIZED_MODEL_ERROR_KINDS)[number];
export const normalizedModelErrorKindSchema: z.ZodType<NormalizedModelErrorKind> = z.enum(
  NORMALIZED_MODEL_ERROR_KINDS,
);

export interface NormalizedModelError {
  readonly kind: NormalizedModelErrorKind;
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  /** Billing mode of the selection that failed; absent when no Bot model is selected (`no_model`). */
  readonly billingMode?: ModelAccessMode | undefined;
  readonly resetsAt?: number | undefined;
  readonly httpStatus?: number | undefined;
  readonly detail?: string | undefined;
}

export const normalizedModelErrorSchema: z.ZodType<NormalizedModelError> = z.object({
  kind: normalizedModelErrorKindSchema,
  code: z.string().min(1).max(80),
  message: z.string().min(1).max(600),
  retryable: z.boolean(),
  billingMode: modelAccessModeSchema.optional(),
  resetsAt: z.number().int().positive().optional(),
  httpStatus: z.number().int().min(100).max(599).optional(),
  detail: z.string().max(1000).optional(),
});

/** Non-secret metadata for a stored environment-scoped BYOK or custom HTTPS credential. */
export interface ModelCredentialSummary {
  readonly id: string;
  readonly environmentId: string;
  readonly label: string;
  readonly provider: ByokProviderId;
  readonly mode: "byok_api" | "custom_https";
  readonly baseUrl?: string | undefined;
  readonly modelId: string;
  readonly keyHint: string;
  readonly keyLast4: string;
  readonly status: ModelCredentialStatus;
  readonly checkedAt: number | null;
  readonly region?: ProviderEndpointRegion | undefined;
  readonly protocol?: ModelProviderProtocol | undefined;
  readonly verifiedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export const modelCredentialSummarySchema: z.ZodType<ModelCredentialSummary> = z.object({
  id: z.string().min(1).max(128),
  environmentId: z.string().min(1).max(128),
  label: z.string().min(1).max(120),
  provider: byokProviderIdSchema,
  mode: z.enum(["byok_api", "custom_https"]),
  baseUrl: z.string().url().max(2048).optional(),
  modelId: z.string().min(1).max(200),
  keyHint: z.string().min(1).max(40),
  keyLast4: z.string().max(16),
  status: modelCredentialStatusSchema,
  checkedAt: z.number().int().nullable(),
  region: providerEndpointRegionSchema.optional(),
  protocol: modelProviderProtocolSchema.optional(),
  verifiedAt: z.number().int().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});

/**
 * Host runtime discovery status of one coding agent, found through the environment's login shell:
 * `ready` (installed and signed in), `sign_in_required` (installed, its own login status check fails),
 * or `not_found`.
 */
export const HOST_RUNTIME_STATUSES = ["ready", "sign_in_required", "not_found"] as const;
export type HostRuntimeStatus = (typeof HOST_RUNTIME_STATUSES)[number];
export const hostRuntimeStatusSchema: z.ZodType<HostRuntimeStatus> = z.enum(HOST_RUNTIME_STATUSES);

/**
 * Host runtime discovery result for one coding agent on an environment. `executablePath` is the
 * absolute path the login shell resolved; `detected` is true whenever `status` is not `not_found`.
 */
export interface DetectedCliAgent {
  readonly id: CliSubscriptionKind;
  readonly binary: string;
  readonly displayName: string;
  readonly detected: boolean;
  readonly status: HostRuntimeStatus;
  readonly executablePath?: string | undefined;
  readonly version?: string | undefined;
  readonly brainAdapterKind: CliBrainAdapterKind;
  readonly codingRunCommand: string;
  readonly updatedAt: number;
}

export const detectedCliAgentSchema: z.ZodType<DetectedCliAgent> = z.object({
  id: cliSubscriptionKindSchema,
  binary: z.string().min(1).max(64),
  displayName: z.string().min(1).max(80),
  detected: z.boolean(),
  status: hostRuntimeStatusSchema,
  executablePath: z.string().max(4096).optional(),
  version: z.string().max(160).optional(),
  brainAdapterKind: cliBrainAdapterKindSchema,
  codingRunCommand: z.string().min(1).max(128),
  updatedAt: z.number().int(),
});

/** Resolved target configuration for one model slot (`brain` or `routineCheap`). */
export interface ModelSlotTarget {
  readonly mode: ModelAccessMode;
  readonly provider: string;
  readonly modelId: string;
  readonly credentialId?: string | undefined;
  readonly cliKind?: CliSubscriptionKind | undefined;
}

export const modelSlotTargetSchema: z.ZodType<ModelSlotTarget> = z.object({
  mode: modelAccessModeSchema,
  provider: z.string().min(1).max(120),
  modelId: z.string().min(1).max(200),
  credentialId: z.string().min(1).max(128).optional(),
  cliKind: cliSubscriptionKindSchema.optional(),
});

/**
 * A Bot's model selection (ADR-0057): stored per Bot only, there is no environment-wide default.
 * `routineCheap` is the model Routines of this Bot use; it follows `brain` unless set on its own.
 */
export interface ModelSlotConfig {
  readonly botId: string;
  readonly brain: ModelSlotTarget;
  readonly routineCheap: ModelSlotTarget;
  readonly updatedAt: number;
}

export const modelSlotConfigSchema: z.ZodType<ModelSlotConfig> = z.object({
  botId: z.string().min(1).max(128),
  brain: modelSlotTargetSchema,
  routineCheap: modelSlotTargetSchema,
  updatedAt: z.number().int(),
});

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
  /** All saved Bot model selections on this environment (used by Models page & Manage step). */
  readonly botModels?: readonly ModelSlotConfig[] | undefined;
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
  botModels: z.array(modelSlotConfigSchema).optional(),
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

/** Connect a listed model provider by verifying its API key before saving (ADR-0070). */
export interface ConnectModelCredentialRequest {
  readonly provider: ListedModelProviderId;
  readonly apiKey: string;
  /** Optional model override to probe instead of the provider's recommended model. */
  readonly modelId?: string | undefined;
  /** Optional Bot whose `brain` slot switches to this provider's model on success. */
  readonly botId?: string | undefined;
}

export const connectModelCredentialRequestSchema: z.ZodType<ConnectModelCredentialRequest> =
  z.object({
    provider: listedModelProviderIdSchema,
    apiKey: z.string().trim().min(1).max(4096),
    modelId: z.string().trim().min(1).max(200).optional(),
    botId: z.string().min(1).max(128).optional(),
  });

export interface ConnectModelCredentialResponse {
  readonly credential: ModelCredentialSummary;
  readonly slots?: ModelSlotConfig | undefined;
  readonly readiness?: ModelReadiness | undefined;
}

export const connectModelCredentialResponseSchema: z.ZodType<ConnectModelCredentialResponse> =
  z.object({
    credential: modelCredentialSummarySchema,
    slots: modelSlotConfigSchema.optional(),
    readiness: modelReadinessSchema.optional(),
  });

// Custom endpoint (SIGO-806)

/** Discover live model IDs from a custom OpenAI- or Anthropic-compatible HTTPS endpoint (ADR-0070). */
export interface DiscoverCustomModelsRequest {
  readonly baseUrl: string;
  readonly protocol: ModelProviderProtocol;
  readonly apiKey?: string | undefined;
}

export const discoverCustomModelsRequestSchema: z.ZodType<DiscoverCustomModelsRequest> = z.object({
  baseUrl: z.string().trim().min(1).max(2048),
  protocol: modelProviderProtocolSchema,
  apiKey: z.string().trim().max(4096).optional(),
});

export interface DiscoverCustomModelsResponse {
  readonly normalizedBaseUrl: string;
  readonly models: readonly string[];
}

export const discoverCustomModelsResponseSchema: z.ZodType<DiscoverCustomModelsResponse> = z.object(
  {
    normalizedBaseUrl: z.string().url().max(2048),
    models: z.array(z.string().min(1).max(200)),
  },
);

/** Verify tool-call capability on a custom OpenAI- or Anthropic-compatible endpoint before saving. */
export interface ConnectCustomEndpointRequest {
  readonly baseUrl: string;
  readonly protocol: ModelProviderProtocol;
  readonly apiKey?: string | undefined;
  readonly modelId: string;
  readonly botId?: string | undefined;
}

export const connectCustomEndpointRequestSchema: z.ZodType<ConnectCustomEndpointRequest> = z.object(
  {
    baseUrl: z.string().trim().min(1).max(2048),
    protocol: modelProviderProtocolSchema,
    apiKey: z.string().trim().max(4096).optional(),
    modelId: z.string().trim().min(1).max(200),
    botId: z.string().min(1).max(128).optional(),
  },
);

export type ConnectCustomEndpointResponse = ConnectModelCredentialResponse;
export const connectCustomEndpointResponseSchema: z.ZodType<ConnectCustomEndpointResponse> =
  connectModelCredentialResponseSchema;

// ---- Credential management (SIGO-805) ----

/** Replace a stored credential's API key only after the new key passes verification. */
export interface ReplaceModelCredentialRequest {
  readonly credentialId: string;
  readonly apiKey: string;
  readonly modelId?: string | undefined;
}

export const replaceModelCredentialRequestSchema: z.ZodType<ReplaceModelCredentialRequest> =
  z.object({
    credentialId: z.string().min(1).max(128),
    apiKey: z.string().trim().min(1).max(4096),
    modelId: z.string().trim().min(1).max(200).optional(),
  });

export interface ReplaceModelCredentialResponse {
  readonly credential: ModelCredentialSummary;
}

export const replaceModelCredentialResponseSchema: z.ZodType<ReplaceModelCredentialResponse> =
  z.object({
    credential: modelCredentialSummarySchema,
  });

/** Re-verify a stored credential using its decrypted key and refresh its status and `checkedAt`. */
export interface RecheckModelCredentialRequest {
  readonly credentialId: string;
}

export const recheckModelCredentialRequestSchema: z.ZodType<RecheckModelCredentialRequest> =
  z.object({
    credentialId: z.string().min(1).max(128),
  });

export interface RecheckModelCredentialResponse {
  readonly credential: ModelCredentialSummary;
  readonly ok: boolean;
  readonly errorCode?: ProviderProbeErrorCode | undefined;
}

export const recheckModelCredentialResponseSchema: z.ZodType<RecheckModelCredentialResponse> =
  z.object({
    credential: modelCredentialSummarySchema,
    ok: z.boolean(),
    errorCode: providerProbeErrorCodeSchema.optional(),
  });

/**
 * Disconnect a stored credential. When any Bot uses this credential, `replacement` is required
 * and applied to those Bots atomically in the same SQLite transaction that deletes the credential.
 */
export interface DisconnectModelCredentialRequest {
  readonly credentialId: string;
  readonly replacement?: ModelSlotTarget | undefined;
}

export const disconnectModelCredentialRequestSchema: z.ZodType<DisconnectModelCredentialRequest> =
  z.object({
    credentialId: z.string().min(1).max(128),
    replacement: modelSlotTargetSchema.optional(),
  });

export interface DisconnectModelCredentialResponse {
  readonly deleted: true;
  readonly credentialId: string;
  readonly updatedBotIds: readonly string[];
}

export const disconnectModelCredentialResponseSchema: z.ZodType<DisconnectModelCredentialResponse> =
  z.object({
    deleted: z.literal(true),
    credentialId: z.string().min(1).max(128),
    updatedBotIds: z.array(z.string().min(1).max(128)),
  });

export const CREDENTIAL_BALANCE_CURRENCIES = ["USD", "CNY"] as const;
export type CredentialBalanceCurrency = (typeof CREDENTIAL_BALANCE_CURRENCIES)[number];
export const credentialBalanceCurrencySchema: z.ZodType<CredentialBalanceCurrency> = z.enum(
  CREDENTIAL_BALANCE_CURRENCIES,
);

export const CREDENTIAL_BALANCE_STATUSES = ["available", "unsupported", "unavailable"] as const;
export type CredentialBalanceStatus = (typeof CREDENTIAL_BALANCE_STATUSES)[number];
export const credentialBalanceStatusSchema: z.ZodType<CredentialBalanceStatus> = z.enum(
  CREDENTIAL_BALANCE_STATUSES,
);

export interface GetCredentialBalanceRequest {
  readonly credentialId: string;
}

export const getCredentialBalanceRequestSchema: z.ZodType<GetCredentialBalanceRequest> = z.object({
  credentialId: z.string().min(1).max(128),
});

/** Live on-demand provider balance (OpenRouter, DeepSeek, Kimi); never persisted to SQLite. */
export interface CredentialBalanceResult {
  readonly credentialId: string;
  readonly provider: ByokProviderId;
  readonly status: CredentialBalanceStatus;
  readonly amount?: number | undefined;
  readonly currency?: CredentialBalanceCurrency | undefined;
  readonly formatted?: string | undefined;
}

export const credentialBalanceResultSchema: z.ZodType<CredentialBalanceResult> = z.object({
  credentialId: z.string().min(1).max(128),
  provider: byokProviderIdSchema,
  status: credentialBalanceStatusSchema,
  amount: z.number().finite().optional(),
  currency: credentialBalanceCurrencySchema.optional(),
  formatted: z.string().max(64).optional(),
});

export interface UpsertModelCredentialRequest {
  readonly id?: string | undefined;
  readonly label: string;
  readonly provider: ByokProviderId;
  readonly mode: "byok_api" | "custom_https";
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly modelId: string;
  readonly region?: ProviderEndpointRegion | undefined;
  readonly protocol?: ModelProviderProtocol | undefined;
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
    region: providerEndpointRegionSchema.optional(),
    protocol: modelProviderProtocolSchema.optional(),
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
  if (trimmed.length === 0) return "none";
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}...${trimmed.slice(-2)}`;
  }
  const prefix = trimmed.slice(0, Math.min(4, trimmed.length - 4));
  const suffix = trimmed.slice(-4);
  return `${prefix}...${suffix}`;
}

/** Return the last four characters of an API key (or the full trimmed value when shorter). */
export function extractKeyLast4(rawKey: string): string {
  const trimmed = rawKey.trim();
  return trimmed.length <= 4 ? trimmed : trimmed.slice(-4);
}

/** Format a live remaining balance as shown in `DeskModels` and `DeskAddProvider` (`$12.40 left`, `¥86.20 left`). */
export function formatCredentialBalance(
  amount: number,
  currency: CredentialBalanceCurrency,
): string {
  const symbol = currency === "CNY" ? "¥" : "$";
  const clamped = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return `${symbol}${clamped.toFixed(2)} left`;
}

/** Return sorted Bot IDs whose `brain` or `routineCheap` slot references the given credential ID. */
export function botIdsUsingCredential(
  botModels: readonly ModelSlotConfig[] | undefined,
  credentialId: string,
): readonly string[] {
  if (!botModels || botModels.length === 0) return [];
  return botModels
    .filter(
      (slot) =>
        slot.brain.credentialId === credentialId || slot.routineCheap.credentialId === credentialId,
    )
    .map((slot) => slot.botId)
    .sort();
}

/** Return sorted Bot IDs whose `brain` or `routineCheap` slot uses the given coding plan. */
export function botIdsUsingCodingPlan(
  botModels: readonly ModelSlotConfig[] | undefined,
  codingPlan: CliSubscriptionKind,
): readonly string[] {
  if (!botModels || botModels.length === 0) return [];
  return botModels
    .filter(
      (slot) =>
        (slot.brain.mode === "subscription_cli" && slot.brain.cliKind === codingPlan) ||
        (slot.routineCheap.mode === "subscription_cli" && slot.routineCheap.cliKind === codingPlan),
    )
    .map((slot) => slot.botId)
    .sort();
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
