import type { Model, Provider } from "@earendil-works/pi-ai";
import * as anthropicMessagesApi from "@earendil-works/pi-ai/api/anthropic-messages";
import * as openaiCompletionsApi from "@earendil-works/pi-ai/api/openai-completions";
import { createProvider, hasApi } from "@earendil-works/pi-ai/models";

import { superviseModelStream, type ModelTurnSupervision } from "./model-turn-supervision.ts";
import type { SessionScopeResolver } from "./subscription-cli-provider.ts";

/** Descriptor for one model exposed by a registered BYOK or custom endpoint brain provider. */
export interface BrainModelDescriptor {
  readonly id: string;
  readonly name?: string | undefined;
  readonly contextWindow?: number | undefined;
  readonly maxTokens?: number | undefined;
}

export interface RegisterOpenAiCompatibleProviderOptions {
  readonly providerId: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId?: string | undefined;
  readonly models?: readonly BrainModelDescriptor[] | undefined;
  readonly contextWindow?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly fetchFn?: typeof globalThis.fetch | undefined;
}

export interface RegisterAnthropicByokProviderOptions {
  readonly providerId: string;
  readonly apiKey: string;
  readonly modelId?: string | undefined;
  readonly models?: readonly BrainModelDescriptor[] | undefined;
  readonly baseUrl?: string | undefined;
  readonly contextWindow?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly fetchFn?: typeof globalThis.fetch | undefined;
}

export interface HttpBrainProviderRuntime {
  readonly supervision: ModelTurnSupervision;
  readonly resolveSessionScope: SessionScopeResolver;
}

function normalizeModelDescriptors(options: {
  readonly providerId: string;
  readonly modelId?: string | undefined;
  readonly models?: readonly BrainModelDescriptor[] | undefined;
  readonly defaultContextWindow: number;
  readonly defaultMaxTokens: number;
}): readonly {
  readonly id: string;
  readonly name: string;
  readonly contextWindow: number;
  readonly maxTokens: number;
}[] {
  const seen = new Set<string>();
  const out: Array<{
    readonly id: string;
    readonly name: string;
    readonly contextWindow: number;
    readonly maxTokens: number;
  }> = [];
  const append = (descriptor: BrainModelDescriptor) => {
    const id = descriptor.id.trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({
      id,
      name: descriptor.name ?? id,
      contextWindow: descriptor.contextWindow ?? options.defaultContextWindow,
      maxTokens: descriptor.maxTokens ?? options.defaultMaxTokens,
    });
  };
  for (const descriptor of options.models ?? []) {
    append(descriptor);
  }
  if (options.modelId !== undefined) {
    append({ id: options.modelId });
  }
  if (out.length === 0) {
    throw new Error(
      `Provider "${options.providerId}" requires at least one modelId or models entry.`,
    );
  }
  return out;
}

function makeNoRedirectFetch(
  baseFetch: typeof globalThis.fetch = globalThis.fetch,
): typeof globalThis.fetch {
  return async (input, init) => {
    const response = await baseFetch(input, { ...init, redirect: "manual" });
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      throw new Error(`HTTP redirect (${response.status}) rejected for custom model endpoint.`);
    }
    return response;
  };
}

/** Build an OpenAI-compatible HTTP `Provider` with no-redirect fetch and turn supervision. */
export function buildOpenAiCompatibleProvider(
  options: RegisterOpenAiCompatibleProviderOptions,
  runtime: HttpBrainProviderRuntime,
): Provider {
  const safeFetch = makeNoRedirectFetch(options.fetchFn);
  const descriptors = normalizeModelDescriptors({
    providerId: options.providerId,
    modelId: options.modelId,
    models: options.models,
    defaultContextWindow: options.contextWindow ?? 128_000,
    defaultMaxTokens: options.maxTokens ?? 4_096,
  });
  const registeredModels: Model<"openai-completions">[] = descriptors.map((descriptor) => ({
    id: descriptor.id,
    name: descriptor.name,
    api: "openai-completions",
    provider: options.providerId,
    baseUrl: options.baseUrl,
    input: ["text"],
    reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: descriptor.contextWindow,
    maxTokens: descriptor.maxTokens,
  }));
  const fallbackModel = registeredModels[0];
  if (!fallbackModel) {
    throw new Error(`Provider "${options.providerId}" registered no OpenAI-compatible models.`);
  }
  return createProvider({
    id: options.providerId,
    name: options.providerId,
    baseUrl: options.baseUrl,
    auth: {
      apiKey: {
        name: `${options.providerId} API key`,
        async resolve() {
          return { auth: { apiKey: options.apiKey, baseUrl: options.baseUrl } };
        },
      },
    },
    models: registeredModels,
    api: {
      stream: (m, ctx, opts) => {
        const target = hasApi(m, "openai-completions") ? m : fallbackModel;
        return superviseModelStream({
          start: (signal) =>
            openaiCompletionsApi.stream(target, ctx, {
              ...opts,
              signal,
              apiKey: options.apiKey,
              fetch: safeFetch,
              maxRetries: 0,
            }),
          signal: opts?.signal,
          supervision: runtime.supervision,
          botId: runtime.resolveSessionScope(opts?.sessionId).botId,
          provider: options.providerId,
          modelId: target.id,
          api: target.api,
        });
      },
      streamSimple: (m, ctx, opts) => {
        const target = hasApi(m, "openai-completions") ? m : fallbackModel;
        return superviseModelStream({
          start: (signal) =>
            openaiCompletionsApi.streamSimple(target, ctx, {
              ...opts,
              signal,
              apiKey: options.apiKey,
              fetch: safeFetch,
              maxRetries: 0,
            }),
          signal: opts?.signal,
          supervision: runtime.supervision,
          botId: runtime.resolveSessionScope(opts?.sessionId).botId,
          provider: options.providerId,
          modelId: target.id,
          api: target.api,
        });
      },
    },
  });
}

/** Build an Anthropic Messages HTTP `Provider` with no-redirect fetch and turn supervision. */
export function buildAnthropicByokProvider(
  options: RegisterAnthropicByokProviderOptions,
  runtime: HttpBrainProviderRuntime,
): Provider {
  const baseUrl = options.baseUrl ?? "https://api.anthropic.com";
  const safeFetch = makeNoRedirectFetch(options.fetchFn);
  const descriptors = normalizeModelDescriptors({
    providerId: options.providerId,
    modelId: options.modelId,
    models: options.models,
    defaultContextWindow: options.contextWindow ?? 200_000,
    defaultMaxTokens: options.maxTokens ?? 8_192,
  });
  const registeredModels: Model<"anthropic-messages">[] = descriptors.map((descriptor) => ({
    id: descriptor.id,
    name: descriptor.name,
    api: "anthropic-messages",
    provider: options.providerId,
    baseUrl,
    input: ["text"],
    reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: descriptor.contextWindow,
    maxTokens: descriptor.maxTokens,
  }));
  const fallbackModel = registeredModels[0];
  if (!fallbackModel) {
    throw new Error(`Provider "${options.providerId}" registered no Anthropic models.`);
  }
  return createProvider({
    id: options.providerId,
    name: options.providerId,
    baseUrl,
    auth: {
      apiKey: {
        name: `${options.providerId} API key`,
        async resolve() {
          return { auth: { apiKey: options.apiKey, baseUrl } };
        },
      },
    },
    models: registeredModels,
    api: {
      stream: (m, ctx, opts) => {
        const target = hasApi(m, "anthropic-messages") ? m : fallbackModel;
        return superviseModelStream({
          start: (signal) =>
            anthropicMessagesApi.stream(target, ctx, {
              ...opts,
              signal,
              apiKey: options.apiKey,
              fetch: safeFetch,
              maxRetries: 0,
            }),
          signal: opts?.signal,
          supervision: runtime.supervision,
          botId: runtime.resolveSessionScope(opts?.sessionId).botId,
          provider: options.providerId,
          modelId: target.id,
          api: target.api,
        });
      },
      streamSimple: (m, ctx, opts) => {
        const target = hasApi(m, "anthropic-messages") ? m : fallbackModel;
        return superviseModelStream({
          start: (signal) =>
            anthropicMessagesApi.streamSimple(target, ctx, {
              ...opts,
              signal,
              apiKey: options.apiKey,
              fetch: safeFetch,
              maxRetries: 0,
            }),
          signal: opts?.signal,
          supervision: runtime.supervision,
          botId: runtime.resolveSessionScope(opts?.sessionId).botId,
          provider: options.providerId,
          modelId: target.id,
          api: target.api,
        });
      },
    },
  });
}
