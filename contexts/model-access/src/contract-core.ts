import { z } from "zod";

import {
  byokProviderIdSchema,
  modelProviderProtocolSchema,
  providerEndpointRegionSchema,
  type ByokProviderId,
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
  readonly provider: ByokProviderId;
  readonly mode: "byok_api" | "custom_https";
  readonly baseUrl?: string | undefined;
  readonly keyLast4: string;
  readonly status: ModelCredentialStatus;
  readonly checkedAt: number | null;
  readonly region?: ProviderEndpointRegion | undefined;
  readonly protocol?: ModelProviderProtocol | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export const modelCredentialSummarySchema: z.ZodType<ModelCredentialSummary> = z.object({
  id: z.string().min(1).max(128),
  environmentId: z.string().min(1).max(128),
  provider: byokProviderIdSchema,
  mode: z.enum(["byok_api", "custom_https"]),
  baseUrl: z.string().url().max(2048).optional(),
  keyLast4: z.string().max(16),
  status: modelCredentialStatusSchema,
  checkedAt: z.number().int().nullable(),
  region: providerEndpointRegionSchema.optional(),
  protocol: modelProviderProtocolSchema.optional(),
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
  /** A coding plan's thinking level (decision 0137); absent runs the coding agent's own setting. */
  readonly effort?: string | undefined;
}

export const modelSlotTargetSchema: z.ZodType<ModelSlotTarget> = z.object({
  mode: modelAccessModeSchema,
  provider: z.string().min(1).max(120),
  modelId: z.string().min(1).max(200),
  credentialId: z.string().min(1).max(128).optional(),
  cliKind: cliSubscriptionKindSchema.optional(),
  // Passed to the coding agent as a launch flag value, so only a plain word.
  effort: z
    .string()
    .regex(/^\w{1,32}$/)
    .optional(),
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
