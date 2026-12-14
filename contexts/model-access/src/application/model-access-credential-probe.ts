import {
  getModelProvider,
  type ConnectCustomEndpointRequest,
  type ConnectCustomEndpointResponse,
  type DiscoverCustomModelsRequest,
  type DiscoverCustomModelsResponse,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelSlotConfig,
  type ProviderEndpointRegion,
  type RecheckModelCredentialResponse,
} from "../contract.ts";
import { ModelAccessError } from "../domain/model-access-error.ts";
import {
  discoverCustomEndpointModels,
  probeCustomEndpoint,
} from "../infrastructure/custom-discovery.ts";
import type { ModelAccessStore } from "../infrastructure/model-access-store.ts";
import { probeModelProvider } from "../infrastructure/provider-probe.ts";
import type { ModelAccessServiceOptions } from "./model-access-service-types.ts";

export interface ModelAccessServiceContext {
  readonly store: ModelAccessStore;
  readonly options: ModelAccessServiceOptions;
  readonly clock: () => number;
  readonly readinessOf: (botId: string) => ModelReadiness;
  readonly readinessInputsChanged: () => void;
}

export type StoredCredentialProbeResult =
  | { readonly ok: true; readonly region?: ProviderEndpointRegion | undefined }
  | {
      readonly ok: false;
      readonly errorCode: RecheckModelCredentialResponse["errorCode"];
      readonly error: ModelAccessError;
    };

function findSlotModelIdForCredential(
  store: ModelAccessStore,
  credentialId: string,
): string | undefined {
  for (const config of store.listBotModels()) {
    if (config.brain.credentialId === credentialId && config.brain.modelId.trim()) {
      return config.brain.modelId.trim();
    }
    if (config.routineCheap.credentialId === credentialId && config.routineCheap.modelId.trim()) {
      return config.routineCheap.modelId.trim();
    }
  }
  return undefined;
}

async function resolveCustomProbeModelId(
  ctx: ModelAccessServiceContext,
  existing: ModelCredentialSummary,
  apiKey: string,
  explicitModelId?: string,
): Promise<
  | { readonly ok: true; readonly modelId: string }
  | {
      readonly ok: false;
      readonly errorCode: RecheckModelCredentialResponse["errorCode"];
      readonly error: ModelAccessError;
    }
> {
  if (!existing.baseUrl) {
    return {
      ok: false,
      errorCode: "network_error",
      error: new ModelAccessError({
        kind: "invalid_request",
        code: "base_url_required",
        message: "Custom endpoints require a base URL.",
        retryable: false,
        billingMode: existing.mode,
      }),
    };
  }
  const protocol = existing.protocol ?? "openai-completions";
  let probeModelId =
    explicitModelId?.trim() || findSlotModelIdForCredential(ctx.store, existing.id);
  if (!probeModelId) {
    const discovered = await discoverCustomEndpointModels({
      baseUrl: existing.baseUrl,
      protocol,
      ...(apiKey.length > 0 && { apiKey }),
      ...(ctx.options.fetchFn !== undefined && { fetchFn: ctx.options.fetchFn }),
      ...(ctx.options.lookupHost !== undefined && { lookupHost: ctx.options.lookupHost }),
      ...(ctx.options.allowLoopbackForTests !== undefined && {
        allowLoopbackForTests: ctx.options.allowLoopbackForTests,
      }),
    });
    if (!discovered.ok) {
      return {
        ok: false,
        errorCode: discovered.errorCode,
        error: new ModelAccessError(discovered.error),
      };
    }
    probeModelId = discovered.models[0];
  }
  if (!probeModelId) {
    return {
      ok: false,
      errorCode: "model_unavailable",
      error: new ModelAccessError({
        kind: "invalid_request",
        code: "model_unavailable",
        message: "No model was found on this custom endpoint to verify the key.",
        retryable: false,
        billingMode: existing.mode,
      }),
    };
  }
  return { ok: true, modelId: probeModelId };
}

export async function probeStoredCredential(
  ctx: ModelAccessServiceContext,
  input: {
    readonly existing: ModelCredentialSummary;
    readonly apiKey: string;
    readonly modelId?: string | undefined;
  },
): Promise<StoredCredentialProbeResult> {
  const { existing, apiKey, modelId } = input;
  if (existing.provider === "custom" || existing.baseUrl) {
    const baseUrl = existing.baseUrl;
    const targetModel = await resolveCustomProbeModelId(ctx, existing, apiKey, modelId);
    if (!targetModel.ok || !baseUrl) {
      return targetModel.ok
        ? {
            ok: false,
            errorCode: "network_error",
            error: new ModelAccessError({
              kind: "invalid_request",
              code: "base_url_required",
              message: "Custom endpoints require a base URL.",
              retryable: false,
              billingMode: existing.mode,
            }),
          }
        : targetModel;
    }
    const probe = await probeCustomEndpoint({
      baseUrl,
      protocol: existing.protocol ?? "openai-completions",
      ...(apiKey.length > 0 && { apiKey }),
      modelId: targetModel.modelId,
      ...(ctx.options.fetchFn !== undefined && { fetchFn: ctx.options.fetchFn }),
      ...(ctx.options.lookupHost !== undefined && { lookupHost: ctx.options.lookupHost }),
      ...(ctx.options.allowLoopbackForTests !== undefined && {
        allowLoopbackForTests: ctx.options.allowLoopbackForTests,
      }),
    });
    if (!probe.ok) {
      return {
        ok: false,
        errorCode: probe.errorCode,
        error: new ModelAccessError(probe.error),
      };
    }
    return { ok: true, region: existing.region };
  }

  const providerDef = getModelProvider(existing.provider);
  const baseUrlOverride = ctx.options.providerBaseUrls?.[existing.provider];
  const probe = await probeModelProvider({
    provider: existing.provider,
    apiKey,
    modelId: modelId?.trim() || providerDef.recommendedModel,
    ...(ctx.options.fetchFn !== undefined && { fetchFn: ctx.options.fetchFn }),
    ...(baseUrlOverride !== undefined && { baseUrlOverride }),
  });
  if (!probe.ok) {
    return {
      ok: false,
      errorCode: probe.errorCode,
      error: new ModelAccessError(probe.error),
    };
  }
  return { ok: true, region: probe.region ?? existing.region };
}

export function createCustomEndpointOperations(ctx: ModelAccessServiceContext): {
  discoverCustomModels(request: DiscoverCustomModelsRequest): Promise<DiscoverCustomModelsResponse>;
  connectCustomEndpoint(
    request: ConnectCustomEndpointRequest,
  ): Promise<ConnectCustomEndpointResponse>;
} {
  return {
    async discoverCustomModels(
      request: DiscoverCustomModelsRequest,
    ): Promise<DiscoverCustomModelsResponse> {
      const result = await discoverCustomEndpointModels({
        baseUrl: request.baseUrl,
        protocol: request.protocol,
        ...(request.apiKey !== undefined && { apiKey: request.apiKey }),
        ...(ctx.options.fetchFn !== undefined && { fetchFn: ctx.options.fetchFn }),
        ...(ctx.options.lookupHost !== undefined && { lookupHost: ctx.options.lookupHost }),
        ...(ctx.options.allowLoopbackForTests !== undefined && {
          allowLoopbackForTests: ctx.options.allowLoopbackForTests,
        }),
      });
      if (!result.ok) {
        throw new ModelAccessError(result.error);
      }
      return {
        normalizedBaseUrl: result.normalizedUrl,
        models: result.models,
      };
    },

    async connectCustomEndpoint(
      request: ConnectCustomEndpointRequest,
    ): Promise<ConnectCustomEndpointResponse> {
      const apiKey = request.apiKey?.trim() ?? "";
      const probe = await probeCustomEndpoint({
        baseUrl: request.baseUrl,
        protocol: request.protocol,
        ...(apiKey.length > 0 && { apiKey }),
        modelId: request.modelId,
        ...(ctx.options.fetchFn !== undefined && { fetchFn: ctx.options.fetchFn }),
        ...(ctx.options.lookupHost !== undefined && { lookupHost: ctx.options.lookupHost }),
        ...(ctx.options.allowLoopbackForTests !== undefined && {
          allowLoopbackForTests: ctx.options.allowLoopbackForTests,
        }),
      });
      if (!probe.ok) {
        throw new ModelAccessError(probe.error);
      }

      const checkedAt = ctx.clock();
      const saved = ctx.store.saveCredential({
        provider: "custom",
        mode: "custom_https",
        apiKey,
        baseUrl: probe.normalizedUrl,
        status: "ok",
        checkedAt,
        protocol: request.protocol,
        now: checkedAt,
      });

      let slots: ModelSlotConfig | undefined;
      let readiness: ModelReadiness | undefined;
      if (request.botId !== undefined) {
        const brain = {
          mode: "custom_https" as const,
          provider: "custom",
          modelId: request.modelId,
          credentialId: saved.id,
        };
        const routineCheap = ctx.store.getRoutineModelOverride(request.botId);
        slots = ctx.store.upsertBotModel({
          botId: request.botId,
          brain,
          ...(routineCheap !== undefined && { routineCheap }),
          now: checkedAt,
        });
        readiness = ctx.readinessOf(request.botId);
      }

      ctx.options.onCredentialsChanged?.();
      ctx.readinessInputsChanged();
      return {
        credential: saved,
        ...(slots !== undefined && { slots }),
        ...(readiness !== undefined && { readiness }),
      };
    },
  };
}
