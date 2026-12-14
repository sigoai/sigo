import { z } from "zod";

/** Supported model provider IDs for API keys and custom endpoints (ADR-0070). */
export const BYOK_PROVIDER_IDS = [
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "deepseek",
  "kimi",
  "custom",
] as const;
export type ByokProviderId = (typeof BYOK_PROVIDER_IDS)[number];
export const byokProviderIdSchema: z.ZodType<ByokProviderId> = z.enum(BYOK_PROVIDER_IDS);

/** Listed API-key providers (excludes `custom`, which allows multiple endpoints per computer). */
export const LISTED_MODEL_PROVIDER_IDS = [
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "deepseek",
  "kimi",
] as const;
export type ListedModelProviderId = (typeof LISTED_MODEL_PROVIDER_IDS)[number];
export const listedModelProviderIdSchema: z.ZodType<ListedModelProviderId> =
  z.enum(LISTED_MODEL_PROVIDER_IDS);

/** Wire protocols supported by model providers and custom endpoints (ADR-0070). */
export const MODEL_PROVIDER_PROTOCOLS = ["anthropic-messages", "openai-completions"] as const;
export type ModelProviderProtocol = (typeof MODEL_PROVIDER_PROTOCOLS)[number];
export const modelProviderProtocolSchema: z.ZodType<ModelProviderProtocol> =
  z.enum(MODEL_PROVIDER_PROTOCOLS);

/** Endpoint region identifiers for multi-region providers such as Kimi. */
export const PROVIDER_ENDPOINT_REGIONS = ["intl", "cn"] as const;
export type ProviderEndpointRegion = (typeof PROVIDER_ENDPOINT_REGIONS)[number];
export const providerEndpointRegionSchema: z.ZodType<ProviderEndpointRegion> =
  z.enum(PROVIDER_ENDPOINT_REGIONS);

/** One endpoint URL served by a listed model provider. */
export interface ModelProviderEndpoint {
  readonly baseUrl: string;
  readonly host: string;
  readonly region?: ProviderEndpointRegion | undefined;
  readonly label?: string | undefined;
}

/** One tool-capable model entry in a provider's curated catalog (ADR-0070). */
export interface CuratedModelDefinition {
  readonly id: string;
  readonly displayName: string;
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly recommended: boolean;
  readonly priceSummary?: string | undefined;
  readonly description?: string | undefined;
}

/** Shared single-source-of-truth definition of one model provider (ADR-0070). */
export interface ModelProviderDefinition {
  readonly id: ByokProviderId;
  readonly displayName: string;
  readonly description: string;
  readonly protocol: ModelProviderProtocol;
  readonly endpoints: readonly ModelProviderEndpoint[];
  readonly keyUrl?: string | undefined;
  readonly usageUrl?: string | undefined;
  readonly supportsBalance: boolean;
  readonly recommendedModel: string;
  readonly models: readonly CuratedModelDefinition[];
  /** Distinctive key prefixes used only to suggest switching providers; never blocks saving. */
  readonly keyPrefixes: readonly string[];
}

/** Canonical catalog of all 7 model providers shared by host daemon, Web, and Mobile. */
export const MODEL_PROVIDERS: readonly ModelProviderDefinition[] = [
  {
    id: "anthropic",
    displayName: "Anthropic",
    description: "Claude models, direct from Anthropic",
    protocol: "anthropic-messages",
    endpoints: [{ baseUrl: "https://api.anthropic.com", host: "api.anthropic.com" }],
    keyUrl: "https://console.anthropic.com/settings/keys",
    usageUrl: "https://console.anthropic.com/settings/billing",
    supportsBalance: false,
    recommendedModel: "claude-sonnet-4-6",
    models: [
      {
        id: "claude-sonnet-4-6",
        displayName: "Claude Sonnet 4.6",
        contextWindow: 200_000,
        maxTokens: 16_384,
        recommended: true,
        priceSummary: "$3 / $15 per 1M",
        description: "Fast, strong at code and tool use.",
      },
      {
        id: "claude-opus-4-6",
        displayName: "Claude Opus 4.6",
        contextWindow: 200_000,
        maxTokens: 16_384,
        recommended: false,
        priceSummary: "$15 / $75 per 1M",
        description: "Deep reasoning for complex engineering tasks.",
      },
      {
        id: "claude-haiku-4-5",
        displayName: "Claude Haiku 4.5",
        contextWindow: 200_000,
        maxTokens: 8_192,
        recommended: false,
        priceSummary: "$1 / $5 per 1M",
        description: "Lightweight and fast for routine tasks.",
      },
    ],
    keyPrefixes: ["sk-ant-"],
  },
  {
    id: "openai",
    displayName: "OpenAI",
    description: "GPT models, direct from OpenAI",
    protocol: "openai-completions",
    endpoints: [{ baseUrl: "https://api.openai.com/v1", host: "api.openai.com" }],
    keyUrl: "https://platform.openai.com/api-keys",
    usageUrl: "https://platform.openai.com/settings/organization/billing/overview",
    supportsBalance: false,
    recommendedModel: "gpt-5",
    models: [
      {
        id: "gpt-5",
        displayName: "GPT-5",
        contextWindow: 400_000,
        maxTokens: 16_384,
        recommended: true,
        priceSummary: "$1.25 / $10 per 1M",
        description: "Flagship reasoning and coding model.",
      },
      {
        id: "gpt-5-mini",
        displayName: "GPT-5 mini",
        contextWindow: 400_000,
        maxTokens: 16_384,
        recommended: false,
        priceSummary: "$0.25 / $2 per 1M",
        description: "Fast and economical for everyday tasks.",
      },
      {
        id: "gpt-4.1",
        displayName: "GPT-4.1",
        contextWindow: 1_047_576,
        maxTokens: 32_768,
        recommended: false,
        priceSummary: "$2 / $8 per 1M",
        description: "Long context with reliable tool calling.",
      },
    ],
    keyPrefixes: ["sk-proj-", "sk-svcacct-"],
  },
  {
    id: "google",
    displayName: "Google Gemini",
    description: "Gemini models from Google AI Studio",
    protocol: "openai-completions",
    endpoints: [
      {
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        host: "generativelanguage.googleapis.com",
      },
    ],
    keyUrl: "https://aistudio.google.com/apikey",
    usageUrl: "https://aistudio.google.com/usage",
    supportsBalance: false,
    recommendedModel: "gemini-2.5-pro",
    models: [
      {
        id: "gemini-2.5-pro",
        displayName: "Gemini 2.5 Pro",
        contextWindow: 1_048_576,
        maxTokens: 65_536,
        recommended: true,
        priceSummary: "$1.25 / $10 per 1M",
        description: "Strong coding and long-context reasoning.",
      },
      {
        id: "gemini-2.5-flash",
        displayName: "Gemini 2.5 Flash",
        contextWindow: 1_048_576,
        maxTokens: 65_536,
        recommended: false,
        priceSummary: "$0.30 / $2.50 per 1M",
        description: "Fast and affordable with 1M context.",
      },
    ],
    keyPrefixes: ["AIza"],
  },
  {
    id: "openrouter",
    displayName: "OpenRouter",
    description: "One key for models from many makers",
    protocol: "openai-completions",
    endpoints: [{ baseUrl: "https://openrouter.ai/api/v1", host: "openrouter.ai" }],
    keyUrl: "https://openrouter.ai/settings/keys",
    usageUrl: "https://openrouter.ai/settings/credits",
    supportsBalance: true,
    recommendedModel: "anthropic/claude-sonnet-4-6",
    models: [
      {
        id: "anthropic/claude-sonnet-4-6",
        displayName: "Claude Sonnet 4.6",
        contextWindow: 200_000,
        maxTokens: 16_384,
        recommended: true,
        priceSummary: "$3 / $15 per 1M",
        description: "Fast, strong at code and tool use.",
      },
      {
        id: "openai/gpt-5",
        displayName: "GPT-5",
        contextWindow: 400_000,
        maxTokens: 16_384,
        recommended: false,
        priceSummary: "$1.25 / $10 per 1M",
        description: "OpenAI flagship via OpenRouter.",
      },
      {
        id: "google/gemini-2.5-pro",
        displayName: "Gemini 2.5 Pro",
        contextWindow: 1_048_576,
        maxTokens: 65_536,
        recommended: false,
        priceSummary: "$1.25 / $10 per 1M",
        description: "Long-context reasoning via OpenRouter.",
      },
      {
        id: "deepseek/deepseek-chat-v3-0324",
        displayName: "DeepSeek V3",
        contextWindow: 128_000,
        maxTokens: 8_192,
        recommended: false,
        priceSummary: "$0.28 / $0.88 per 1M",
        description: "Low-cost general coding model.",
      },
    ],
    keyPrefixes: ["sk-or-"],
  },
  {
    id: "deepseek",
    displayName: "DeepSeek",
    description: "DeepSeek models at low cost",
    protocol: "openai-completions",
    endpoints: [{ baseUrl: "https://api.deepseek.com/v1", host: "api.deepseek.com" }],
    keyUrl: "https://platform.deepseek.com/api_keys",
    usageUrl: "https://platform.deepseek.com/top_up",
    supportsBalance: true,
    recommendedModel: "deepseek-chat",
    models: [
      {
        id: "deepseek-chat",
        displayName: "DeepSeek Chat",
        contextWindow: 128_000,
        maxTokens: 8_192,
        recommended: true,
        priceSummary: "$0.28 / $0.42 per 1M",
        description: "Fast coding and tool use at low cost.",
      },
      {
        id: "deepseek-reasoner",
        displayName: "DeepSeek Reasoner",
        contextWindow: 128_000,
        maxTokens: 16_384,
        recommended: false,
        priceSummary: "$0.28 / $0.42 per 1M",
        description: "Extended chain-of-thought reasoning.",
      },
    ],
    keyPrefixes: [],
  },
  {
    id: "kimi",
    displayName: "Kimi",
    description: "Kimi models from Moonshot AI",
    protocol: "openai-completions",
    endpoints: [
      {
        baseUrl: "https://api.moonshot.ai/v1",
        host: "api.moonshot.ai",
        region: "intl",
        label: "International",
      },
      {
        baseUrl: "https://api.moonshot.cn/v1",
        host: "api.moonshot.cn",
        region: "cn",
        label: "China",
      },
    ],
    keyUrl: "https://platform.moonshot.ai/console/api-keys",
    usageUrl: "https://platform.moonshot.ai/console/pay",
    supportsBalance: true,
    recommendedModel: "kimi-k2.5",
    models: [
      {
        id: "kimi-k2.5",
        displayName: "Kimi K2.5",
        contextWindow: 256_000,
        maxTokens: 16_384,
        recommended: true,
        priceSummary: "$0.60 / $2.50 per 1M",
        description: "Flagship Kimi model for coding and agents.",
      },
      {
        id: "kimi-k2-turbo-preview",
        displayName: "Kimi K2 Turbo",
        contextWindow: 256_000,
        maxTokens: 16_384,
        recommended: false,
        priceSummary: "$1.15 / $8 per 1M",
        description: "High-speed Kimi model for interactive work.",
      },
    ],
    keyPrefixes: [],
  },
  {
    id: "custom",
    displayName: "Custom endpoint",
    description: "Ollama, LM Studio, vLLM or any OpenAI- or Anthropic-compatible server",
    protocol: "openai-completions",
    endpoints: [],
    supportsBalance: false,
    recommendedModel: "",
    models: [],
    keyPrefixes: [],
  },
];

function buildProviderMap(): Readonly<Record<ByokProviderId, ModelProviderDefinition>> {
  const entries = new Map<ByokProviderId, ModelProviderDefinition>(
    MODEL_PROVIDERS.map((provider) => [provider.id, provider]),
  );
  function requireProvider(id: ByokProviderId): ModelProviderDefinition {
    const found = entries.get(id);
    if (!found) throw new Error(`Missing model provider definition for "${id}".`);
    return found;
  }
  return {
    anthropic: requireProvider("anthropic"),
    openai: requireProvider("openai"),
    google: requireProvider("google"),
    openrouter: requireProvider("openrouter"),
    deepseek: requireProvider("deepseek"),
    kimi: requireProvider("kimi"),
    custom: requireProvider("custom"),
  };
}

/** O(1) lookup table from provider ID to its canonical registry entry. */
export const MODEL_PROVIDER_BY_ID: Readonly<Record<ByokProviderId, ModelProviderDefinition>> =
  buildProviderMap();

/** Return the canonical provider definition from the shared registry. */
export function getModelProvider(id: ByokProviderId): ModelProviderDefinition {
  return MODEL_PROVIDER_BY_ID[id];
}

/** Return the user-facing display name for a model provider. */
export function getModelProviderLabel(id: ByokProviderId): string {
  return MODEL_PROVIDER_BY_ID[id].displayName;
}

/** Return the provider's recommended model ID (empty string for custom endpoints). */
export function getRecommendedModelId(id: ByokProviderId): string {
  return MODEL_PROVIDER_BY_ID[id].recommendedModel;
}

/** Return the matching regional endpoint for a provider, falling back to its primary endpoint. */
export function getProviderEndpoint(
  id: ByokProviderId,
  region?: ProviderEndpointRegion,
): ModelProviderEndpoint | undefined {
  const endpoints = MODEL_PROVIDER_BY_ID[id].endpoints;
  if (region !== undefined) {
    const regional = endpoints.find((endpoint) => endpoint.region === region);
    if (regional) return regional;
  }
  return endpoints[0];
}

/** Look up a curated model entry by provider and model ID. */
export function findCuratedModel(
  providerId: ByokProviderId,
  modelId: string,
): CuratedModelDefinition | undefined {
  return MODEL_PROVIDER_BY_ID[providerId].models.find((model) => model.id === modelId);
}

const PREFIX_MATCHERS: readonly { readonly prefix: string; readonly providerId: ByokProviderId }[] =
  MODEL_PROVIDERS.flatMap((provider) =>
    provider.keyPrefixes.map((prefix) => ({ prefix, providerId: provider.id })),
  ).sort((left, right) => right.prefix.length - left.prefix.length);

/**
 * Identify a provider from a pasted API key's distinctive prefix for switch suggestions (ADR-0070).
 * Returns `undefined` when the prefix is ambiguous or unrecognized; never blocks saving.
 */
export function detectProviderFromApiKey(rawKey: string): ByokProviderId | undefined {
  const trimmed = rawKey.trim();
  if (!trimmed) return undefined;
  return PREFIX_MATCHERS.find((entry) => trimmed.startsWith(entry.prefix))?.providerId;
}
