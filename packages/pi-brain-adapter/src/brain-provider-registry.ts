import type { Model, Models, MutableModels, Provider } from "@earendil-works/pi-ai";
import * as anthropicMessagesApi from "@earendil-works/pi-ai/api/anthropic-messages";
import * as openaiCompletionsApi from "@earendil-works/pi-ai/api/openai-completions";
import { createModels, createProvider, hasApi } from "@earendil-works/pi-ai/models";

import type { CliMcpToolExecutor } from "./cli-mcp-bridge.ts";
import type { CliSubprocessPort, SubscriptionCliAdapterKind } from "./cli-subprocess-port.ts";
import { superviseModelStream, type ModelTurnSupervision } from "./model-turn-supervision.ts";
import {
  createSubscriptionCliProvider,
  type CliSessionCursor,
  type CliActivity,
  type SessionScopeResolver,
  type SubscriptionCliProviderController,
} from "./subscription-cli-provider.ts";

/** Quota exhaustion notification surfaced to Host daemon from any registered brain provider. */
export interface BrainQuotaExhaustedEvent {
  readonly provider: string;
  readonly modelId: string;
  readonly botId?: string | undefined;
  readonly message: string;
  readonly resetsAt?: number | undefined;
}

export interface RegisterCliSubscriptionProvidersOptions {
  /** Coding plan subprocess port, always injected by the composition root (Node in production, fake in tests). */
  readonly subprocess: CliSubprocessPort;
  readonly mcpBridgeSocketPath?: string | undefined;
  readonly onQuotaExhausted?: ((event: BrainQuotaExhaustedEvent) => void) | undefined;
}

export interface RegisterOpenAiCompatibleProviderOptions {
  readonly providerId: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly contextWindow?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly fetchFn?: typeof globalThis.fetch | undefined;
}

export interface RegisterAnthropicByokProviderOptions {
  readonly providerId: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly baseUrl?: string | undefined;
  readonly contextWindow?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly fetchFn?: typeof globalThis.fetch | undefined;
}

/**
 * Pi-free multi-provider registry handle passed into `createPiBrainAdapter`.
 * Supports dynamic registration of personal subscription CLI, BYOK, and custom HTTPS providers
 * without leaking `@earendil-works/*` types outside `@sigo/pi-brain-adapter` (ADR-0031, ADR-0032).
 */
export interface BrainProviderRegistryHandle {
  registerCliSubscriptionProviders(options: RegisterCliSubscriptionProvidersOptions): void;
  registerOpenAiCompatibleProvider(options: RegisterOpenAiCompatibleProviderOptions): void;
  registerAnthropicByokProvider(options: RegisterAnthropicByokProviderOptions): void;
  unregisterProvider(providerId: string): void;
  hasProvider(providerId: string): boolean;
  listProviderIds(): readonly string[];
  inspectCliCursors(): readonly CliSessionCursor[];
  invalidateBotCliSessions(botId: string, keepEpoch?: number): Promise<void>;
}

interface InternalRegistryBinding {
  readonly models: Models;
  /** Add a provider to the registry; test support uses it to register a scripted provider. */
  addProvider(provider: Provider): void;
  setSessionScopeResolver(resolver: SessionScopeResolver): void;
  setBridgeToolExecutor(executor: CliMcpToolExecutor | undefined): void;
  subscribeCliActivity(botId: string, listener: (event: CliActivity) => void): () => void;
  invalidateBotCliSessions(botId: string, keepEpoch?: number): Promise<void>;
}

const registryBindings = new WeakMap<BrainProviderRegistryHandle, InternalRegistryBinding>();

/** Internal lookup used by `createPiBrainAdapter` to obtain the bound `pi-ai` `Models` collection. */
export function resolveProviderRegistryBinding(
  handle: BrainProviderRegistryHandle,
): InternalRegistryBinding {
  const binding = registryBindings.get(handle);
  if (!binding) {
    throw new Error(
      "Invalid BrainProviderRegistryHandle: create it via createBrainProviderRegistry().",
    );
  }
  return binding;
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

const defaultScopeResolver: SessionScopeResolver = (sessionId) => ({
  botId: sessionId ?? "default",
  compactionEpoch: 0,
});

/**
 * Create a Pi-free multi-provider registry backing `createPiBrainAdapter` with dynamic provider
 * updates for BYOK keys, custom HTTPS OpenAI-compatible endpoints, and personal subscription CLIs.
 */
export interface BrainProviderRegistryOptions {
  /**
   * Deadlines for API key and custom endpoint turns, the same ones coding plan turns get
   * (ADR-0057), so every Bot turn ends.
   */
  readonly modelTurnSupervision?: ModelTurnSupervision | undefined;
}

export function createBrainProviderRegistry(
  registryOptions: BrainProviderRegistryOptions = {},
): BrainProviderRegistryHandle {
  const models: MutableModels = createModels();
  const supervision = registryOptions.modelTurnSupervision ?? {};
  const cliControllers = new Map<SubscriptionCliAdapterKind, SubscriptionCliProviderController>();
  const activityListeners = new Map<string, Set<(event: CliActivity) => void>>();

  let scopeResolver: SessionScopeResolver = defaultScopeResolver;
  let bridgeToolExecutor: CliMcpToolExecutor | undefined;

  const dynamicScopeResolver: SessionScopeResolver = (sessionId) => scopeResolver(sessionId);
  const dynamicBridgeToolExecutor: CliMcpToolExecutor = async (input) => {
    if (!bridgeToolExecutor) {
      return { text: `Tool "${input.name}" is unavailable on this runtime.`, isError: true };
    }
    return bridgeToolExecutor(input);
  };

  const handle: BrainProviderRegistryHandle = {
    registerCliSubscriptionProviders(options: RegisterCliSubscriptionProvidersOptions): void {
      const { subprocess } = options;
      const specs: readonly {
        readonly adapter: SubscriptionCliAdapterKind;
        readonly defaultModels: readonly { readonly id: string; readonly name: string }[];
      }[] = [
        {
          adapter: "claude-agent-sdk",
          defaultModels: [
            { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5 (Subscription)" },
            { id: "claude-opus-4-5", name: "Claude Opus 4.5 (Subscription)" },
            { id: "claude-haiku-4-5", name: "Claude Haiku 4.5 (Subscription)" },
          ],
        },
        {
          adapter: "codex-app-server",
          defaultModels: [
            { id: "gpt-5-codex", name: "GPT-5 Codex (Subscription)" },
            { id: "o4-mini", name: "o4-mini (Subscription)" },
          ],
        },
        {
          adapter: "antigravity-acp",
          defaultModels: [
            { id: "antigravity-pro", name: "Antigravity Pro (Subscription)" },
            { id: "antigravity-flash", name: "Antigravity Flash (Subscription)" },
          ],
        },
      ];

      for (const spec of specs) {
        const controller = createSubscriptionCliProvider({
          adapter: spec.adapter,
          subprocess,
          defaultModels: spec.defaultModels,
          resolveSessionScope: dynamicScopeResolver,
          executeBridgeTool: dynamicBridgeToolExecutor,
          onActivity(botId, event) {
            for (const listener of activityListeners.get(botId) ?? []) {
              try {
                listener(event);
              } catch {
                // A disconnected activity consumer must not fail the model turn.
              }
            }
          },
          ...(options.mcpBridgeSocketPath !== undefined && {
            mcpBridgeSocketPath: options.mcpBridgeSocketPath,
          }),
          ...(options.onQuotaExhausted !== undefined && {
            onQuotaExhausted: (evt) => options.onQuotaExhausted?.(evt),
          }),
        });
        cliControllers.set(spec.adapter, controller);
        models.setProvider(controller.provider);
      }
    },

    registerOpenAiCompatibleProvider(options: RegisterOpenAiCompatibleProviderOptions): void {
      const safeFetch = makeNoRedirectFetch(options.fetchFn);
      const model: Model<"openai-completions"> = {
        id: options.modelId,
        name: options.modelId,
        api: "openai-completions",
        provider: options.providerId,
        baseUrl: options.baseUrl,
        input: ["text"],
        reasoning: false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: options.contextWindow ?? 128_000,
        maxTokens: options.maxTokens ?? 4_096,
      };
      const provider: Provider = createProvider({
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
        models: [model],
        api: {
          stream: (m, ctx, opts) => {
            const target = hasApi(m, "openai-completions") ? m : model;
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
              supervision,
              botId: dynamicScopeResolver(opts?.sessionId).botId,
              provider: options.providerId,
              modelId: target.id,
              api: target.api,
            });
          },
          streamSimple: (m, ctx, opts) => {
            const target = hasApi(m, "openai-completions") ? m : model;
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
              supervision,
              botId: dynamicScopeResolver(opts?.sessionId).botId,
              provider: options.providerId,
              modelId: target.id,
              api: target.api,
            });
          },
        },
      });
      models.setProvider(provider);
    },

    registerAnthropicByokProvider(options: RegisterAnthropicByokProviderOptions): void {
      const baseUrl = options.baseUrl ?? "https://api.anthropic.com";
      const safeFetch = makeNoRedirectFetch(options.fetchFn);
      const model: Model<"anthropic-messages"> = {
        id: options.modelId,
        name: options.modelId,
        api: "anthropic-messages",
        provider: options.providerId,
        baseUrl,
        input: ["text"],
        reasoning: false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: options.contextWindow ?? 200_000,
        maxTokens: options.maxTokens ?? 8_192,
      };
      const provider: Provider = createProvider({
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
        models: [model],
        api: {
          stream: (m, ctx, opts) => {
            const target = hasApi(m, "anthropic-messages") ? m : model;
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
              supervision,
              botId: dynamicScopeResolver(opts?.sessionId).botId,
              provider: options.providerId,
              modelId: target.id,
              api: target.api,
            });
          },
          streamSimple: (m, ctx, opts) => {
            const target = hasApi(m, "anthropic-messages") ? m : model;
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
              supervision,
              botId: dynamicScopeResolver(opts?.sessionId).botId,
              provider: options.providerId,
              modelId: target.id,
              api: target.api,
            });
          },
        },
      });
      models.setProvider(provider);
    },

    unregisterProvider(providerId: string): void {
      models.deleteProvider(providerId);
    },

    hasProvider(providerId: string): boolean {
      return models.getProvider(providerId) !== undefined;
    },

    listProviderIds(): readonly string[] {
      return models.getProviders().map((p) => p.id);
    },

    inspectCliCursors(): readonly CliSessionCursor[] {
      const all: CliSessionCursor[] = [];
      for (const controller of cliControllers.values()) {
        all.push(...controller.listCursors());
      }
      return all;
    },

    async invalidateBotCliSessions(botId: string, keepEpoch?: number): Promise<void> {
      for (const controller of cliControllers.values()) {
        await controller.invalidateBot(botId, keepEpoch);
      }
    },
  };

  registryBindings.set(handle, {
    models,
    addProvider(provider) {
      models.setProvider(provider);
    },
    setSessionScopeResolver(resolver) {
      scopeResolver = resolver;
    },
    setBridgeToolExecutor(executor) {
      bridgeToolExecutor = executor;
    },
    subscribeCliActivity(botId, listener) {
      const listeners = activityListeners.get(botId) ?? new Set();
      listeners.add(listener);
      activityListeners.set(botId, listeners);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && activityListeners.get(botId) === listeners) {
          activityListeners.delete(botId);
        }
      };
    },
    invalidateBotCliSessions: (botId, keepEpoch) =>
      handle.invalidateBotCliSessions(botId, keepEpoch),
  });

  return handle;
}
