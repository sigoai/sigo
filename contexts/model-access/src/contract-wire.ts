import { z } from "zod";

import {
  cliSubscriptionKindSchema,
  codingCliChoiceSchema,
  detectedCliAgentSchema,
  modelCredentialSummarySchema,
  modelSlotConfigSchema,
  modelSlotTargetSchema,
  providerProbeErrorCodeSchema,
  type CliSubscriptionKind,
  type CodingCliChoice,
  type DetectedCliAgent,
  type ModelCredentialSummary,
  type ModelSlotConfig,
  type ModelSlotTarget,
  type ProviderProbeErrorCode,
} from "./contract-core.ts";
import {
  coalescedQuotaEventSchema,
  codingPlanReadinessSchema,
  modelReadinessSchema,
  quotaWindowStateSchema,
  type CoalescedQuotaEvent,
  type CodingPlanReadiness,
  type ModelReadiness,
  type QuotaWindowState,
} from "./contract-readiness.ts";
import {
  byokProviderIdSchema,
  listedModelProviderIdSchema,
  modelProviderProtocolSchema,
  type ByokProviderId,
  type ListedModelProviderId,
  type ModelProviderProtocol,
} from "./provider-registry.ts";

// ---- Request & Response Wire Schemas ----

export interface ModelAccessOverviewRequest {
  readonly botId?: string | undefined;
}

export const modelAccessOverviewRequestSchema: z.ZodType<ModelAccessOverviewRequest> = z.object({
  botId: z.string().min(1).max(128).optional(),
});

/** One Model or Thinking choice of a coding plan, in the coding agent's own words (decision 0137). */
export interface CodingPlanChoice {
  readonly value: string;
  readonly name: string;
  readonly description?: string | undefined;
}

/** One of a coding plan's own models; `efforts` lists its thinking levels when they differ from the plan's. */
export interface CodingPlanModelChoice extends CodingPlanChoice {
  readonly efforts?: readonly CodingPlanChoice[] | undefined;
}

/** The Model and Thinking choices a coding plan offers on the Bot's computer; `Default` is not listed. */
export interface CodingPlanChoices {
  readonly codingPlan: CliSubscriptionKind;
  readonly models: readonly CodingPlanModelChoice[];
  /** Thinking levels of the agent's default model; empty when it offers none. */
  readonly efforts: readonly CodingPlanChoice[];
}

const codingPlanChoiceShape = {
  value: z.string().min(1).max(256),
  name: z.string().min(1).max(256),
  description: z.string().max(300).optional(),
};
const effortChoiceSchema: z.ZodType<CodingPlanChoice> = z.object({
  ...codingPlanChoiceShape,
  value: z.string().regex(/^\w{1,32}$/),
});

export const codingPlanChoicesSchema: z.ZodType<CodingPlanChoices> = z.object({
  codingPlan: cliSubscriptionKindSchema,
  models: z
    .array(
      z.object({
        ...codingPlanChoiceShape,
        efforts: z.array(effortChoiceSchema).max(20).optional(),
      }),
    )
    .max(64),
  efforts: z.array(effortChoiceSchema).max(20),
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
  /** Whether the requested Bot's model sees images; absent while it has no model that can be asked. */
  readonly botSeesImages?: boolean | undefined;
  readonly quotaWindows: readonly QuotaWindowState[];
  /** Model and Thinking choices of the coding plans on this environment; absent from older hosts. */
  readonly codingPlanChoices?: readonly CodingPlanChoices[] | undefined;
}

export const modelAccessOverviewResponseSchema: z.ZodType<ModelAccessOverviewResponse> = z.object({
  environmentId: z.string().min(1).max(128),
  credentials: z.array(modelCredentialSummarySchema),
  detectedClis: z.array(detectedCliAgentSchema),
  codingPlans: z.array(codingPlanReadinessSchema),
  codingPlanChoices: z.array(codingPlanChoicesSchema).max(8).optional(),
  botModel: modelSlotConfigSchema.optional(),
  botModels: z.array(modelSlotConfigSchema).optional(),
  readiness: modelReadinessSchema.optional(),
  botSeesImages: z.boolean().optional(),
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
  readonly terminal: { readonly coreId: string; readonly terminalId: string };
  /** The login command as the person would type it, for example `codex login`. */
  readonly command: string;
}

export const startCodingPlanSignInResponseSchema: z.ZodType<StartCodingPlanSignInResponse> =
  z.object({
    terminal: z.object({
      coreId: z.string().min(1).max(256),
      terminalId: z.string().min(1).max(256),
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

/**
 * Save a Bot's model selection. A selection that is not ready is still saved; its readiness then
 * shows the fix. Without a saved selection, `brain` is required.
 */
export interface UpdateModelSlotsRequest {
  readonly botId: string;
  readonly brain?: ModelSlotTarget | undefined;
}

export const updateModelSlotsRequestSchema: z.ZodType<UpdateModelSlotsRequest> = z.object({
  botId: z.string().min(1).max(128),
  brain: modelSlotTargetSchema.optional(),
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
