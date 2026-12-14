import { z } from "zod";

import {
  MODEL_ACCESS_API_PATHS,
  clearQuotaResponseSchema,
  connectCustomEndpointResponseSchema,
  connectModelCredentialResponseSchema,
  credentialBalanceResultSchema,
  deleteModelCredentialResponseSchema,
  detectCliAgentsResponseSchema,
  disconnectModelCredentialResponseSchema,
  discoverCustomModelsResponseSchema,
  getQuotaResponseSchema,
  modelAccessOverviewResponseSchema,
  normalizedModelErrorSchema,
  recheckModelCredentialResponseSchema,
  replaceModelCredentialResponseSchema,
  reportQuotaResponseSchema,
  startCodingPlanSignInResponseSchema,
  updateModelSlotsResponseSchema,
  upsertModelCredentialResponseSchema,
  type ClearQuotaRequest,
  type ClearQuotaResponse,
  type ConnectCustomEndpointRequest,
  type ConnectCustomEndpointResponse,
  type ConnectModelCredentialRequest,
  type ConnectModelCredentialResponse,
  type CredentialBalanceResult,
  type DeleteModelCredentialResponse,
  type DetectCliAgentsResponse,
  type DisconnectModelCredentialRequest,
  type DisconnectModelCredentialResponse,
  type DiscoverCustomModelsRequest,
  type DiscoverCustomModelsResponse,
  type GetCredentialBalanceRequest,
  type GetQuotaResponse,
  type ModelAccessOverviewRequest,
  type ModelAccessOverviewResponse,
  type NormalizedModelError,
  type RecheckModelCredentialRequest,
  type RecheckModelCredentialResponse,
  type ReplaceModelCredentialRequest,
  type ReplaceModelCredentialResponse,
  type ReportQuotaRequest,
  type ReportQuotaResponse,
  type StartCodingPlanSignInRequest,
  type StartCodingPlanSignInResponse,
  type UpdateModelSlotsRequest,
  type UpdateModelSlotsResponse,
  type UpsertModelCredentialRequest,
  type UpsertModelCredentialResponse,
} from "./contract.ts";

const modelAccessErrorBodySchema = z.object({
  error: z.string().optional(),
  message: z.string().optional(),
  normalizedError: normalizedModelErrorSchema.optional(),
});

/** Structured error body parsed from Host daemon `/api/models/*` error responses. */
export interface ParsedModelAccessErrorBody {
  readonly code: string;
  readonly message: string;
  readonly normalizedError?: NormalizedModelError | undefined;
}

/** Parse a Host daemon `/api/models/*` JSON error body safely without throwing. */
export function parseModelAccessErrorBody(raw: unknown): ParsedModelAccessErrorBody | undefined {
  const parsed = modelAccessErrorBodySchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const code = parsed.data.error ?? parsed.data.normalizedError?.code;
  const message = parsed.data.message ?? parsed.data.normalizedError?.message ?? code;
  if (!code && !message) return undefined;
  return {
    code: code ?? "model_request_failed",
    message: message ?? "Request failed.",
    ...(parsed.data.normalizedError !== undefined && {
      normalizedError: parsed.data.normalizedError,
    }),
  };
}

/** Typed client error preserving Host daemon's stable error code and normalized error details. */
export class ModelAccessRequestError extends Error {
  readonly code: string;
  readonly status: number;
  readonly normalizedError?: NormalizedModelError | undefined;

  constructor(
    code: string,
    message: string,
    status: number,
    normalizedError?: NormalizedModelError,
  ) {
    super(message);
    this.name = "ModelAccessRequestError";
    this.code = code;
    this.status = status;
    this.normalizedError = normalizedError;
  }
}

/** Transport port injected by Web, Mobile, or test callers to hit Host daemon `/api/models/*`. */
export interface ModelAccessApiTransport {
  postJson(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
}

/** Fetch environment/Bot model credentials (metadata only), detected CLIs, slots, and quota windows. */
export async function getModelAccessOverview(
  transport: ModelAccessApiTransport,
  request: ModelAccessOverviewRequest = {},
  signal?: AbortSignal,
): Promise<ModelAccessOverviewResponse> {
  const raw = await transport.postJson(
    MODEL_ACCESS_API_PATHS.overview,
    request.botId ? { botId: request.botId } : {},
    signal,
  );
  return modelAccessOverviewResponseSchema.parse(raw);
}

/** Trigger live detection of locally installed coding CLI agents (`claude`, `codex`, `antigravity`/`agy`). */
export async function detectCliAgents(
  transport: ModelAccessApiTransport,
  signal?: AbortSignal,
): Promise<DetectCliAgentsResponse> {
  const raw = await transport.postJson(MODEL_ACCESS_API_PATHS.detectCli, {}, signal);
  return detectCliAgentsResponseSchema.parse(raw);
}

/** Verify an API key against its provider before saving, optionally switching a Bot to its model. */
export async function connectModelCredential(
  transport: ModelAccessApiTransport,
  request: ConnectModelCredentialRequest,
  signal?: AbortSignal,
): Promise<ConnectModelCredentialResponse> {
  const raw = await transport.postJson(
    MODEL_ACCESS_API_PATHS.connectCredential,
    { ...request },
    signal,
  );
  return connectModelCredentialResponseSchema.parse(raw);
}

// Custom endpoint (SIGO-806)

/** Discover live model IDs from a custom OpenAI- or Anthropic-compatible HTTPS endpoint. */
export async function discoverCustomModels(
  transport: ModelAccessApiTransport,
  request: DiscoverCustomModelsRequest,
  signal?: AbortSignal,
): Promise<DiscoverCustomModelsResponse> {
  const raw = await transport.postJson(
    MODEL_ACCESS_API_PATHS.discoverCustomModels,
    { ...request },
    signal,
  );
  return discoverCustomModelsResponseSchema.parse(raw);
}

/** Verify tool-call capability on a custom HTTPS endpoint before saving and optionally switching a Bot. */
export async function connectCustomEndpoint(
  transport: ModelAccessApiTransport,
  request: ConnectCustomEndpointRequest,
  signal?: AbortSignal,
): Promise<ConnectCustomEndpointResponse> {
  const raw = await transport.postJson(
    MODEL_ACCESS_API_PATHS.connectCustomEndpoint,
    { ...request },
    signal,
  );
  return connectCustomEndpointResponseSchema.parse(raw);
}

// ---- Credential management (SIGO-805) ----

/** Verify a replacement API key against its provider and swap it atomically on success. */
export async function replaceModelCredential(
  transport: ModelAccessApiTransport,
  request: ReplaceModelCredentialRequest,
  signal?: AbortSignal,
): Promise<ReplaceModelCredentialResponse> {
  const raw = await transport.postJson(
    MODEL_ACCESS_API_PATHS.replaceCredential,
    { ...request },
    signal,
  );
  return replaceModelCredentialResponseSchema.parse(raw);
}

/** Re-probe a stored credential and return its refreshed status and check time. */
export async function recheckModelCredential(
  transport: ModelAccessApiTransport,
  request: RecheckModelCredentialRequest,
  signal?: AbortSignal,
): Promise<RecheckModelCredentialResponse> {
  const raw = await transport.postJson(
    MODEL_ACCESS_API_PATHS.recheckCredential,
    { ...request },
    signal,
  );
  return recheckModelCredentialResponseSchema.parse(raw);
}

/** Disconnect a stored credential, optionally switching affected Bots to `replacement` atomically. */
export async function disconnectModelCredential(
  transport: ModelAccessApiTransport,
  request: DisconnectModelCredentialRequest,
  signal?: AbortSignal,
): Promise<DisconnectModelCredentialResponse> {
  const raw = await transport.postJson(
    MODEL_ACCESS_API_PATHS.disconnectCredential,
    { ...request },
    signal,
  );
  return disconnectModelCredentialResponseSchema.parse(raw);
}

/** Fetch live on-demand balance for OpenRouter, DeepSeek, or Kimi (never persisted). */
export async function getCredentialBalance(
  transport: ModelAccessApiTransport,
  request: GetCredentialBalanceRequest,
  signal?: AbortSignal,
): Promise<CredentialBalanceResult> {
  const raw = await transport.postJson(
    MODEL_ACCESS_API_PATHS.getCredentialBalance,
    { ...request },
    signal,
  );
  return credentialBalanceResultSchema.parse(raw);
}

/** Save an encrypted BYOK API key or SSRF-verified custom HTTPS OpenAI-compatible endpoint. */
export async function upsertModelCredential(
  transport: ModelAccessApiTransport,
  request: UpsertModelCredentialRequest,
  signal?: AbortSignal,
): Promise<UpsertModelCredentialResponse> {
  const raw = await transport.postJson(
    MODEL_ACCESS_API_PATHS.upsertCredential,
    { ...request },
    signal,
  );
  return upsertModelCredentialResponseSchema.parse(raw);
}

/** Delete an environment-scoped model credential. */
export async function deleteModelCredential(
  transport: ModelAccessApiTransport,
  credentialId: string,
  signal?: AbortSignal,
): Promise<DeleteModelCredentialResponse> {
  const raw = await transport.postJson(
    MODEL_ACCESS_API_PATHS.deleteCredential,
    { credentialId },
    signal,
  );
  return deleteModelCredentialResponseSchema.parse(raw);
}

/** Update environment default or per-Bot `ModelSlotConfig`. */
export async function updateModelSlots(
  transport: ModelAccessApiTransport,
  request: UpdateModelSlotsRequest,
  signal?: AbortSignal,
): Promise<UpdateModelSlotsResponse> {
  const raw = await transport.postJson(MODEL_ACCESS_API_PATHS.updateSlots, { ...request }, signal);
  return updateModelSlotsResponseSchema.parse(raw);
}

/** Inspect active environment-scoped `QuotaWindowState`s and coalesced event queues. */
export async function getQuotaStatus(
  transport: ModelAccessApiTransport,
  signal?: AbortSignal,
): Promise<GetQuotaResponse> {
  const raw = await transport.postJson(MODEL_ACCESS_API_PATHS.getQuota, {}, signal);
  return getQuotaResponseSchema.parse(raw);
}

/** Report a subscription quota exhaustion window on the environment. */
export async function reportQuotaWindow(
  transport: ModelAccessApiTransport,
  request: ReportQuotaRequest,
  signal?: AbortSignal,
): Promise<ReportQuotaResponse> {
  const raw = await transport.postJson(MODEL_ACCESS_API_PATHS.reportQuota, { ...request }, signal);
  return reportQuotaResponseSchema.parse(raw);
}

/** Clear an exhausted subscription quota window and flush coalesced resume batches immediately. */
export async function clearQuotaWindow(
  transport: ModelAccessApiTransport,
  request: ClearQuotaRequest,
  signal?: AbortSignal,
): Promise<ClearQuotaResponse> {
  const raw = await transport.postJson(MODEL_ACCESS_API_PATHS.clearQuota, { ...request }, signal);
  return clearQuotaResponseSchema.parse(raw);
}

/** Open a terminal on the environment that runs the coding plan's own login command (ADR-0057). */
export async function startCodingPlanSignIn(
  transport: ModelAccessApiTransport,
  request: StartCodingPlanSignInRequest,
  signal?: AbortSignal,
): Promise<StartCodingPlanSignInResponse> {
  const raw = await transport.postJson(
    MODEL_ACCESS_API_PATHS.signIn,
    { codingPlan: request.codingPlan },
    signal,
  );
  return startCodingPlanSignInResponseSchema.parse(raw);
}
