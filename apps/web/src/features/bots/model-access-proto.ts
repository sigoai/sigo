import {
  createDaemonRpcClient,
  isDaemonRpcError,
  ModelAccessService,
  StatusCode,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";
import { ModelAccessRequestError, type ModelAccessApiTransport } from "@sigo/model-access/client";
import {
  MODEL_ACCESS_API_PATHS,
  clearQuotaRequestSchema,
  clearQuotaResponseSchema,
  connectCustomEndpointRequestSchema,
  connectCustomEndpointResponseSchema,
  connectModelCredentialRequestSchema,
  connectModelCredentialResponseSchema,
  credentialBalanceResultSchema,
  detectCliAgentsResponseSchema,
  disconnectModelCredentialRequestSchema,
  disconnectModelCredentialResponseSchema,
  discoverCustomModelsRequestSchema,
  discoverCustomModelsResponseSchema,
  getCredentialBalanceRequestSchema,
  getQuotaResponseSchema,
  modelAccessOverviewRequestSchema,
  modelAccessOverviewResponseSchema,
  normalizedModelErrorSchema,
  recheckModelCredentialRequestSchema,
  recheckModelCredentialResponseSchema,
  replaceModelCredentialRequestSchema,
  replaceModelCredentialResponseSchema,
  reportQuotaRequestSchema,
  reportQuotaResponseSchema,
  startCodingPlanSignInRequestSchema,
  startCodingPlanSignInResponseSchema,
  updateModelSlotsRequestSchema,
  updateModelSlotsResponseSchema,
  type NormalizedModelError,
} from "@sigo/model-access/contract";
import { openLocalSession, type Carrier } from "@sigo/secure-channel";

export { ModelAccessRequestError };

import {
  decodeProtoCoalescedEvent,
  decodeProtoCodingPlanChoices,
  decodeProtoCodingPlanReadiness,
  decodeProtoCredential,
  decodeProtoDetectedCli,
  decodeProtoReadiness,
  decodeProtoSlotConfig,
  decodeProtoQuotaWindow,
  encodeProtoSlotTarget,
} from "./model-access-proto-codec.ts";

/** All 14 Model Access routes served by `sigo.model_access.v1.ModelAccessService` in `sigo-runtime`. */
export const PROTO_MODEL_ACCESS_PATHS: ReadonlySet<string> = new Set(
  Object.values(MODEL_ACCESS_API_PATHS),
);

function parseNormalizedError(raw: string | undefined): NormalizedModelError | undefined {
  if (!raw) return undefined;
  try {
    const parsed = normalizedModelErrorSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    // Ignore malformed optional error details and fall back to status/domainCode mapping.
    return undefined;
  }
}

function mapStatusToHttp(status: StatusCode, domainCode: string, explicitStatus?: string): number {
  const parsed = explicitStatus ? Number(explicitStatus) : Number.NaN;
  if (Number.isInteger(parsed) && parsed >= 400 && parsed <= 599) return parsed;
  if (domainCode === "credential_not_found" || domainCode === "bot_not_found") return 404;
  if (domainCode === "credential_in_use") return 409;
  if (domainCode === "core_unavailable" || domainCode === "runtime_unavailable") return 503;
  if (status === StatusCode.NOT_FOUND) return 404;
  if (status === StatusCode.UNAVAILABLE) return 503;
  if (status === StatusCode.PERMISSION_DENIED) return 403;
  if (status === StatusCode.INVALID_ARGUMENT) return 400;
  if (status === StatusCode.FAILED_PRECONDITION) return 422;
  return 500;
}

interface DaemonRpcErrorLike {
  readonly status: StatusCode;
  readonly domainCode: string;
  readonly rpcMessage: string;
  readonly details: Readonly<Record<string, string>>;
}

function asDaemonRpcError(error: unknown): DaemonRpcErrorLike | undefined {
  if (isDaemonRpcError(error)) return error;
  if (
    error instanceof Error &&
    "status" in error &&
    typeof error.status === "number" &&
    "domainCode" in error &&
    typeof error.domainCode === "string" &&
    "rpcMessage" in error &&
    typeof error.rpcMessage === "string" &&
    "details" in error &&
    typeof error.details === "object" &&
    error.details !== null
  ) {
    return error as DaemonRpcErrorLike;
  }
  return undefined;
}

function mapRpcError(error: unknown): never {
  const rpcError = asDaemonRpcError(error);
  if (rpcError) {
    const normalizedError = parseNormalizedError(rpcError.details.normalized_error);
    const httpStatus = mapStatusToHttp(
      rpcError.status,
      rpcError.domainCode,
      rpcError.details.http_status,
    );
    const code = normalizedError?.code ?? (rpcError.domainCode || "model_request_failed");
    const message = normalizedError?.message ?? (rpcError.rpcMessage || code);
    throw new ModelAccessRequestError(code, message, httpStatus, normalizedError);
  }
  throw error;
}

/** Invoke a `ModelAccessService` Protobuf RPC corresponding to a `/api/models/*` contract route. */
export async function callProtoModelAccessRoute(
  rpc: DaemonRpcClient,
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const callOptions = signal ? { signal } : undefined;
  try {
    if (path === MODEL_ACCESS_API_PATHS.overview) {
      const req = modelAccessOverviewRequestSchema.parse(body);
      const resp = await rpc.unary(
        ModelAccessService.method.getOverview,
        { botId: req.botId ?? "" },
        callOptions,
      );
      return modelAccessOverviewResponseSchema.parse({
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
      });
    }

    if (path === MODEL_ACCESS_API_PATHS.detectCli) {
      const resp = await rpc.unary(ModelAccessService.method.detectCliAgents, {}, callOptions);
      return detectCliAgentsResponseSchema.parse({
        detectedClis: resp.detectedClis.map(decodeProtoDetectedCli),
        recommendedCodingCli: resp.recommendedCodingCli,
      });
    }

    if (path === MODEL_ACCESS_API_PATHS.updateSlots) {
      const req = updateModelSlotsRequestSchema.parse(body);
      const resp = await rpc.unary(
        ModelAccessService.method.updateSlots,
        {
          botId: req.botId,
          ...(req.brain && { brain: encodeProtoSlotTarget(req.brain) }),
          ...(req.routineCheap && { routineCheap: encodeProtoSlotTarget(req.routineCheap) }),
        },
        callOptions,
      );
      if (!resp.slots || !resp.readiness) throw new Error("Missing slots or readiness.");
      return updateModelSlotsResponseSchema.parse({
        slots: decodeProtoSlotConfig(resp.slots),
        readiness: decodeProtoReadiness(resp.readiness),
      });
    }

    if (path === MODEL_ACCESS_API_PATHS.connectCredential) {
      const req = connectModelCredentialRequestSchema.parse(body);
      const resp = await rpc.unary(
        ModelAccessService.method.connectCredential,
        {
          provider: req.provider,
          apiKey: req.apiKey,
          modelId: req.modelId ?? "",
          botId: req.botId ?? "",
        },
        callOptions,
      );
      if (!resp.credential) throw new Error("Missing connected credential.");
      return connectModelCredentialResponseSchema.parse({
        credential: decodeProtoCredential(resp.credential),
        ...(resp.slots && { slots: decodeProtoSlotConfig(resp.slots) }),
        ...(resp.readiness && { readiness: decodeProtoReadiness(resp.readiness) }),
      });
    }

    if (path === MODEL_ACCESS_API_PATHS.discoverCustomModels) {
      const req = discoverCustomModelsRequestSchema.parse(body);
      const resp = await rpc.unary(
        ModelAccessService.method.discoverCustomModels,
        {
          baseUrl: req.baseUrl,
          protocol: req.protocol,
          apiKey: req.apiKey ?? "",
        },
        callOptions,
      );
      return discoverCustomModelsResponseSchema.parse({
        normalizedBaseUrl: resp.normalizedBaseUrl,
        models: [...resp.models],
      });
    }

    if (path === MODEL_ACCESS_API_PATHS.connectCustomEndpoint) {
      const req = connectCustomEndpointRequestSchema.parse(body);
      const resp = await rpc.unary(
        ModelAccessService.method.connectCustomEndpoint,
        {
          baseUrl: req.baseUrl,
          protocol: req.protocol,
          apiKey: req.apiKey ?? "",
          modelId: req.modelId,
          botId: req.botId ?? "",
        },
        callOptions,
      );
      if (!resp.credential) throw new Error("Missing connected custom endpoint.");
      return connectCustomEndpointResponseSchema.parse({
        credential: decodeProtoCredential(resp.credential),
        ...(resp.slots && { slots: decodeProtoSlotConfig(resp.slots) }),
        ...(resp.readiness && { readiness: decodeProtoReadiness(resp.readiness) }),
      });
    }

    if (path === MODEL_ACCESS_API_PATHS.replaceCredential) {
      const req = replaceModelCredentialRequestSchema.parse(body);
      const resp = await rpc.unary(
        ModelAccessService.method.replaceCredential,
        {
          credentialId: req.credentialId,
          apiKey: req.apiKey,
          modelId: req.modelId ?? "",
        },
        callOptions,
      );
      if (!resp.credential) throw new Error("Missing replaced credential.");
      return replaceModelCredentialResponseSchema.parse({
        credential: decodeProtoCredential(resp.credential),
      });
    }

    if (path === MODEL_ACCESS_API_PATHS.recheckCredential) {
      const req = recheckModelCredentialRequestSchema.parse(body);
      const resp = await rpc.unary(
        ModelAccessService.method.recheckCredential,
        { credentialId: req.credentialId },
        callOptions,
      );
      if (!resp.credential) throw new Error("Missing rechecked credential.");
      return recheckModelCredentialResponseSchema.parse({
        credential: decodeProtoCredential(resp.credential),
        ok: resp.ok,
        ...(resp.errorCode.length > 0 && { errorCode: resp.errorCode }),
      });
    }

    if (path === MODEL_ACCESS_API_PATHS.disconnectCredential) {
      const req = disconnectModelCredentialRequestSchema.parse(body);
      const resp = await rpc.unary(
        ModelAccessService.method.disconnectCredential,
        {
          credentialId: req.credentialId,
          ...(req.replacement && { replacement: encodeProtoSlotTarget(req.replacement) }),
        },
        callOptions,
      );
      return disconnectModelCredentialResponseSchema.parse({
        deleted: resp.deleted,
        credentialId: resp.credentialId,
        updatedBotIds: [...resp.updatedBotIds],
      });
    }

    if (path === MODEL_ACCESS_API_PATHS.getCredentialBalance) {
      const req = getCredentialBalanceRequestSchema.parse(body);
      const resp = await rpc.unary(
        ModelAccessService.method.getCredentialBalance,
        { credentialId: req.credentialId },
        callOptions,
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

    if (path === MODEL_ACCESS_API_PATHS.getQuota) {
      const resp = await rpc.unary(ModelAccessService.method.getQuota, {}, callOptions);
      return getQuotaResponseSchema.parse({
        windows: resp.windows.map(decodeProtoQuotaWindow),
        queuedEvents: resp.queuedEvents.map(decodeProtoCoalescedEvent),
        nextWakeAt: resp.hasNextWakeAt ? resp.nextWakeAt : null,
      });
    }

    if (path === MODEL_ACCESS_API_PATHS.reportQuota) {
      const req = reportQuotaRequestSchema.parse(body);
      const resp = await rpc.unary(
        ModelAccessService.method.reportQuota,
        {
          subscriptionKey: req.subscriptionKey,
          hasResetsAt: req.resetsAt !== undefined,
          resetsAt: req.resetsAt ?? 0,
          reason: req.reason,
          affectedBotIds: req.affectedBotIds ? [...req.affectedBotIds] : [],
        },
        callOptions,
      );
      if (!resp.window) throw new Error("Missing quota window.");
      return reportQuotaResponseSchema.parse({
        window: decodeProtoQuotaWindow(resp.window),
      });
    }

    if (path === MODEL_ACCESS_API_PATHS.clearQuota) {
      const req = clearQuotaRequestSchema.parse(body);
      const resp = await rpc.unary(
        ModelAccessService.method.clearQuota,
        { subscriptionKey: req.subscriptionKey },
        callOptions,
      );
      if (!resp.window) throw new Error("Missing cleared quota window.");
      return clearQuotaResponseSchema.parse({
        window: decodeProtoQuotaWindow(resp.window),
        flushedBatches: resp.flushedBatches,
      });
    }

    if (path === MODEL_ACCESS_API_PATHS.signIn) {
      const req = startCodingPlanSignInRequestSchema.parse(body);
      const resp = await rpc.unary(
        ModelAccessService.method.startCodingPlanSignIn,
        { codingPlan: req.codingPlan },
        callOptions,
      );
      if (!resp.terminal) throw new Error("Missing sign-in terminal reference.");
      return startCodingPlanSignInResponseSchema.parse({
        terminal: {
          coreId: resp.terminal.coreId,
          address: resp.terminal.address,
        },
        command: resp.command,
      });
    }
  } catch (error) {
    mapRpcError(error);
  }

  throw new Error(`Unsupported proto Model Access route: ${path}`);
}

/**
 * Create a `ModelAccessApiTransport` routing all 14 `/api/models/*` paths over
 * `ModelAccessService` Protobuf RPCs.
 */
export function createProtoModelAccessTransport(
  openCarrier: (signal?: AbortSignal) => Carrier | Promise<Carrier>,
  fallback: ModelAccessApiTransport,
): ModelAccessApiTransport {
  return {
    async postJson(path, body, signal) {
      if (!PROTO_MODEL_ACCESS_PATHS.has(path)) {
        return fallback.postJson(path, body, signal);
      }
      const carrier = await openCarrier(signal);
      const session = await openLocalSession(carrier, "initiator");
      const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
      try {
        return await callProtoModelAccessRoute(rpc, path, body, signal);
      } finally {
        rpc.dispose();
        session.close();
      }
    },
  };
}
