import {
  ModelAccessService,
  type DaemonRpcClient,
  type MessageInit,
  type ProtoMessage,
  type ProtoMethodSpec,
} from "@sigo/daemon-protocol";

import {
  codingCliChoiceSchema,
  credentialBalanceResultSchema,
  disconnectModelCredentialResponseSchema,
  discoverCustomModelsResponseSchema,
  providerProbeErrorCodeSchema,
  startCodingPlanSignInResponseSchema,
  type ClearQuotaRequest,
  type ClearQuotaResponse,
  type ConnectCustomEndpointRequest,
  type ConnectCustomEndpointResponse,
  type ConnectModelCredentialRequest,
  type ConnectModelCredentialResponse,
  type CredentialBalanceResult,
  type DetectCliAgentsResponse,
  type DisconnectModelCredentialRequest,
  type DisconnectModelCredentialResponse,
  type DiscoverCustomModelsRequest,
  type DiscoverCustomModelsResponse,
  type GetCredentialBalanceRequest,
  type GetQuotaResponse,
  type ModelAccessOverviewRequest,
  type ModelAccessOverviewResponse,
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
} from "../contract.ts";
import {
  decodeProtoCoalescedEvent,
  decodeProtoCodingPlanChoices,
  decodeProtoCodingPlanReadiness,
  decodeProtoCredential,
  decodeProtoDetectedCli,
  decodeProtoQuotaWindow,
  decodeProtoReadiness,
  decodeProtoSlotConfig,
  encodeProtoSlotTarget,
} from "./proto-model-access-codec.ts";
import { mapProtoModelAccessRpcError } from "./proto-model-access-errors.ts";

const methods = ModelAccessService.method;

/** Run one unary RPC, surfacing domain failures as `ModelAccessRequestError`. */
async function call<I extends ProtoMessage, O extends ProtoMessage>(
  rpc: DaemonRpcClient,
  method: ProtoMethodSpec<I, O, "unary">,
  input: MessageInit<I>,
  signal: AbortSignal | undefined,
): Promise<O> {
  try {
    return await rpc.unary(method, input, signal && { signal });
  } catch (error) {
    return mapProtoModelAccessRpcError(error);
  }
}

/** Unwrap a message field the Host daemon always sets on success. */
function required<T>(value: T | undefined, field: string): T {
  if (value === undefined) throw new Error(`Model Access response omitted ${field}.`);
  return value;
}

/** Fetch environment/Bot model credentials (metadata only), detected CLIs, slots, and quota windows. */
export async function getModelAccessOverview(
  rpc: DaemonRpcClient,
  request: ModelAccessOverviewRequest = {},
  signal?: AbortSignal,
): Promise<ModelAccessOverviewResponse> {
  const resp = await call(rpc, methods.getOverview, { botId: request.botId ?? "" }, signal);
  return {
    environmentId: resp.environmentId,
    credentials: resp.credentials.map(decodeProtoCredential),
    detectedClis: resp.detectedClis.map(decodeProtoDetectedCli),
    codingPlans: resp.codingPlans.map(decodeProtoCodingPlanReadiness),
    ...(resp.codingPlanChoices.length > 0 && {
      codingPlanChoices: resp.codingPlanChoices.map(decodeProtoCodingPlanChoices),
    }),
    ...(resp.botModel && { botModel: decodeProtoSlotConfig(resp.botModel) }),
    botModels: resp.botModels.map(decodeProtoSlotConfig),
    ...(resp.readiness && { readiness: decodeProtoReadiness(resp.readiness) }),
    quotaWindows: resp.quotaWindows.map(decodeProtoQuotaWindow),
  };
}

/** Trigger live detection of locally installed coding CLI agents (`claude`, `codex`, `antigravity`/`agy`). */
export async function detectCliAgents(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<DetectCliAgentsResponse> {
  const resp = await call(rpc, methods.detectCliAgents, {}, signal);
  return {
    detectedClis: resp.detectedClis.map(decodeProtoDetectedCli),
    recommendedCodingCli: codingCliChoiceSchema.parse(resp.recommendedCodingCli),
  };
}

/** Verify an API key against its provider before saving, optionally switching a Bot to its model. */
export async function connectModelCredential(
  rpc: DaemonRpcClient,
  request: ConnectModelCredentialRequest,
  signal?: AbortSignal,
): Promise<ConnectModelCredentialResponse> {
  const resp = await call(
    rpc,
    methods.connectCredential,
    {
      provider: request.provider,
      apiKey: request.apiKey.trim(),
      modelId: request.modelId?.trim() ?? "",
      botId: request.botId ?? "",
    },
    signal,
  );
  return {
    credential: decodeProtoCredential(required(resp.credential, "credential")),
    ...(resp.slots && { slots: decodeProtoSlotConfig(resp.slots) }),
    ...(resp.readiness && { readiness: decodeProtoReadiness(resp.readiness) }),
  };
}

// Custom endpoint (SIGO-806)

/** Discover live model IDs from a custom OpenAI- or Anthropic-compatible HTTPS endpoint. */
export async function discoverCustomModels(
  rpc: DaemonRpcClient,
  request: DiscoverCustomModelsRequest,
  signal?: AbortSignal,
): Promise<DiscoverCustomModelsResponse> {
  const resp = await call(
    rpc,
    methods.discoverCustomModels,
    {
      baseUrl: request.baseUrl.trim(),
      protocol: request.protocol,
      apiKey: request.apiKey?.trim() ?? "",
    },
    signal,
  );
  return discoverCustomModelsResponseSchema.parse({
    normalizedBaseUrl: resp.normalizedBaseUrl,
    models: resp.models,
  });
}

/** Verify tool-call capability on a custom HTTPS endpoint before saving and optionally switching a Bot. */
export async function connectCustomEndpoint(
  rpc: DaemonRpcClient,
  request: ConnectCustomEndpointRequest,
  signal?: AbortSignal,
): Promise<ConnectCustomEndpointResponse> {
  const resp = await call(
    rpc,
    methods.connectCustomEndpoint,
    {
      baseUrl: request.baseUrl.trim(),
      protocol: request.protocol,
      apiKey: request.apiKey?.trim() ?? "",
      modelId: request.modelId.trim(),
      botId: request.botId ?? "",
    },
    signal,
  );
  return {
    credential: decodeProtoCredential(required(resp.credential, "credential")),
    ...(resp.slots && { slots: decodeProtoSlotConfig(resp.slots) }),
    ...(resp.readiness && { readiness: decodeProtoReadiness(resp.readiness) }),
  };
}

// ---- Credential management (SIGO-805) ----

/** Verify a replacement API key against its provider and swap it atomically on success. */
export async function replaceModelCredential(
  rpc: DaemonRpcClient,
  request: ReplaceModelCredentialRequest,
  signal?: AbortSignal,
): Promise<ReplaceModelCredentialResponse> {
  const resp = await call(
    rpc,
    methods.replaceCredential,
    {
      credentialId: request.credentialId,
      apiKey: request.apiKey.trim(),
      modelId: request.modelId?.trim() ?? "",
    },
    signal,
  );
  return { credential: decodeProtoCredential(required(resp.credential, "credential")) };
}

/** Re-probe a stored credential and return its refreshed status and check time. */
export async function recheckModelCredential(
  rpc: DaemonRpcClient,
  request: RecheckModelCredentialRequest,
  signal?: AbortSignal,
): Promise<RecheckModelCredentialResponse> {
  const resp = await call(
    rpc,
    methods.recheckCredential,
    { credentialId: request.credentialId },
    signal,
  );
  return {
    credential: decodeProtoCredential(required(resp.credential, "credential")),
    ok: resp.ok,
    ...(resp.errorCode.length > 0 && {
      errorCode: providerProbeErrorCodeSchema.parse(resp.errorCode),
    }),
  };
}

/** Disconnect a stored credential, optionally switching affected Bots to `replacement` atomically. */
export async function disconnectModelCredential(
  rpc: DaemonRpcClient,
  request: DisconnectModelCredentialRequest,
  signal?: AbortSignal,
): Promise<DisconnectModelCredentialResponse> {
  const resp = await call(
    rpc,
    methods.disconnectCredential,
    {
      credentialId: request.credentialId,
      ...(request.replacement && { replacement: encodeProtoSlotTarget(request.replacement) }),
    },
    signal,
  );
  return disconnectModelCredentialResponseSchema.parse({
    deleted: resp.deleted,
    credentialId: resp.credentialId,
    updatedBotIds: resp.updatedBotIds,
  });
}

/** Fetch live on-demand balance for OpenRouter, DeepSeek, or Kimi (never persisted). */
export async function getCredentialBalance(
  rpc: DaemonRpcClient,
  request: GetCredentialBalanceRequest,
  signal?: AbortSignal,
): Promise<CredentialBalanceResult> {
  const resp = await call(
    rpc,
    methods.getCredentialBalance,
    { credentialId: request.credentialId },
    signal,
  );
  return credentialBalanceResultSchema.parse({
    credentialId: resp.credentialId,
    provider: resp.provider,
    status: resp.status,
    ...(resp.hasAmount && { amount: resp.amount }),
    ...(resp.currency.length > 0 && { currency: resp.currency }),
    ...(resp.formatted.length > 0 && { formatted: resp.formatted }),
  });
}

/** Update environment default or per-Bot `ModelSlotConfig`. */
export async function updateModelSlots(
  rpc: DaemonRpcClient,
  request: UpdateModelSlotsRequest,
  signal?: AbortSignal,
): Promise<UpdateModelSlotsResponse> {
  const resp = await call(
    rpc,
    methods.updateSlots,
    {
      botId: request.botId,
      ...(request.brain && { brain: encodeProtoSlotTarget(request.brain) }),
      ...(request.routineCheap && { routineCheap: encodeProtoSlotTarget(request.routineCheap) }),
    },
    signal,
  );
  return {
    slots: decodeProtoSlotConfig(required(resp.slots, "slots")),
    readiness: decodeProtoReadiness(required(resp.readiness, "readiness")),
  };
}

/** Inspect active environment-scoped `QuotaWindowState`s and coalesced event queues. */
export async function getQuotaStatus(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<GetQuotaResponse> {
  const resp = await call(rpc, methods.getQuota, {}, signal);
  return {
    windows: resp.windows.map(decodeProtoQuotaWindow),
    queuedEvents: resp.queuedEvents.map(decodeProtoCoalescedEvent),
    nextWakeAt: resp.hasNextWakeAt ? resp.nextWakeAt : null,
  };
}

/** Report a subscription quota exhaustion window on the environment. */
export async function reportQuotaWindow(
  rpc: DaemonRpcClient,
  request: ReportQuotaRequest,
  signal?: AbortSignal,
): Promise<ReportQuotaResponse> {
  const resp = await call(
    rpc,
    methods.reportQuota,
    {
      subscriptionKey: request.subscriptionKey.trim(),
      hasResetsAt: request.resetsAt !== undefined,
      resetsAt: request.resetsAt ?? 0,
      reason: request.reason.trim(),
      affectedBotIds: request.affectedBotIds ? [...request.affectedBotIds] : [],
    },
    signal,
  );
  return { window: decodeProtoQuotaWindow(required(resp.window, "window")) };
}

/** Clear an exhausted subscription quota window and flush coalesced resume batches immediately. */
export async function clearQuotaWindow(
  rpc: DaemonRpcClient,
  request: ClearQuotaRequest,
  signal?: AbortSignal,
): Promise<ClearQuotaResponse> {
  const resp = await call(
    rpc,
    methods.clearQuota,
    { subscriptionKey: request.subscriptionKey.trim() },
    signal,
  );
  return {
    window: decodeProtoQuotaWindow(required(resp.window, "window")),
    flushedBatches: resp.flushedBatches,
  };
}

/** Open a terminal on the environment that runs the coding plan's own login command (ADR-0057). */
export async function startCodingPlanSignIn(
  rpc: DaemonRpcClient,
  request: StartCodingPlanSignInRequest,
  signal?: AbortSignal,
): Promise<StartCodingPlanSignInResponse> {
  const resp = await call(
    rpc,
    methods.startCodingPlanSignIn,
    { codingPlan: request.codingPlan },
    signal,
  );
  const terminal = required(resp.terminal, "terminal");
  return startCodingPlanSignInResponseSchema.parse({
    terminal: { coreId: terminal.coreId, terminalId: terminal.terminalId },
    command: resp.command,
  });
}
