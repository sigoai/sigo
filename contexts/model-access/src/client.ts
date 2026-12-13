import {
  MODEL_ACCESS_API_PATHS,
  clearQuotaResponseSchema,
  deleteModelCredentialResponseSchema,
  detectCliAgentsResponseSchema,
  getQuotaResponseSchema,
  modelAccessOverviewResponseSchema,
  reportQuotaResponseSchema,
  startCodingPlanSignInResponseSchema,
  updateModelSlotsResponseSchema,
  upsertModelCredentialResponseSchema,
  type ClearQuotaRequest,
  type ClearQuotaResponse,
  type DeleteModelCredentialResponse,
  type DetectCliAgentsResponse,
  type GetQuotaResponse,
  type ModelAccessOverviewRequest,
  type ModelAccessOverviewResponse,
  type ReportQuotaRequest,
  type ReportQuotaResponse,
  type StartCodingPlanSignInRequest,
  type StartCodingPlanSignInResponse,
  type UpdateModelSlotsRequest,
  type UpdateModelSlotsResponse,
  type UpsertModelCredentialRequest,
  type UpsertModelCredentialResponse,
} from "./contract.ts";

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
