import { z } from "zod";

import {
  getModelProvider,
  type ListedModelProviderId,
  type ModelProviderEndpoint,
  type ModelProviderProtocol,
  type NormalizedModelError,
  type ProviderEndpointRegion,
  type ProviderProbeErrorCode,
} from "../contract.ts";
import {
  buildProviderProbeError,
  classifyProviderProbeHttpError,
} from "../domain/provider-probe-errors.ts";

/** Default 30-second verification timeout (ADR-0070); probes never retry. */
export const PROVIDER_PROBE_TIMEOUT_MS = 30_000;

const PROBE_TOOL_NAME = "sigo_probe_echo";
const ANTHROPIC_API_VERSION = "2023-06-01";

export interface ProviderProbeOptions {
  readonly provider: ListedModelProviderId;
  readonly apiKey: string;
  readonly modelId?: string | undefined;
  readonly fetchFn?: typeof globalThis.fetch | undefined;
  readonly timeoutMs?: number | undefined;
  /** Optional base URL override for local HTTP provider testing. */
  readonly baseUrlOverride?: string | undefined;
}

export type ProviderProbeResult =
  | {
      readonly ok: true;
      readonly modelId: string;
      readonly region?: ProviderEndpointRegion | undefined;
    }
  | {
      readonly ok: false;
      readonly errorCode: ProviderProbeErrorCode;
      readonly error: NormalizedModelError;
    };

const anthropicToolResponseSchema = z.object({
  content: z.array(
    z.object({
      type: z.string(),
      name: z.string().optional(),
    }),
  ),
  stop_reason: z.string().nullable().optional(),
});

const openAiToolResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable().optional(),
        message: z.object({
          tool_calls: z
            .array(
              z.object({
                function: z
                  .object({
                    name: z.string().min(1),
                  })
                  .optional(),
              }),
            )
            .optional(),
        }),
      }),
    )
    .min(1),
});

function buildEndpointUrl(baseUrl: string, protocol: ModelProviderProtocol): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (protocol === "anthropic-messages") {
    if (trimmed.endsWith("/v1/messages")) return trimmed;
    if (trimmed.endsWith("/v1")) return `${trimmed}/messages`;
    return `${trimmed}/v1/messages`;
  }
  return trimmed.endsWith("/chat/completions") ? trimmed : `${trimmed}/chat/completions`;
}

function buildProbeRequest(input: {
  readonly provider: ListedModelProviderId;
  readonly protocol: ModelProviderProtocol;
  readonly apiKey: string;
  readonly modelId: string;
}): { readonly headers: Record<string, string>; readonly body: string } {
  const { provider, protocol, apiKey, modelId } = input;
  if (protocol === "anthropic-messages") {
    return {
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_API_VERSION,
      },
      body: JSON.stringify({
        model: modelId,
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
        tools: [
          {
            name: PROBE_TOOL_NAME,
            description: "Connectivity and tool-call capability probe.",
            input_schema: {
              type: "object",
              properties: { ok: { type: "boolean" } },
              additionalProperties: false,
            },
          },
        ],
        tool_choice: { type: "tool", name: PROBE_TOOL_NAME },
      }),
    };
  }

  // OpenAI GPT-5 models require max_completion_tokens rather than max_tokens.
  const tokenBudget = provider === "openai" ? { max_completion_tokens: 16 } : { max_tokens: 1 };

  return {
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: modelId,
      ...tokenBudget,
      messages: [{ role: "user", content: "ping" }],
      tools: [
        {
          type: "function",
          function: {
            name: PROBE_TOOL_NAME,
            description: "Connectivity and tool-call capability probe.",
            parameters: {
              type: "object",
              properties: { ok: { type: "boolean" } },
              additionalProperties: false,
            },
          },
        },
      ],
      tool_choice: { type: "function", function: { name: PROBE_TOOL_NAME } },
    }),
  };
}

function hasToolCallResponse(
  body: unknown,
  protocol: ModelProviderProtocol,
): "ok" | "tool_unsupported" | "malformed" {
  if (protocol === "anthropic-messages") {
    const parsed = anthropicToolResponseSchema.safeParse(body);
    if (!parsed.success) return "malformed";
    const hasToolBlock = parsed.data.content.some((block) => block.type === "tool_use");
    if (hasToolBlock || parsed.data.stop_reason === "tool_use") return "ok";
    return "tool_unsupported";
  }

  const parsed = openAiToolResponseSchema.safeParse(body);
  if (!parsed.success) return "malformed";
  const choice = parsed.data.choices[0];
  if (!choice) return "malformed";
  const toolCalls = choice.message.tool_calls;
  if ((toolCalls && toolCalls.length > 0) || choice.finish_reason === "tool_calls") {
    return "ok";
  }
  return "tool_unsupported";
}

async function readResponseBodySafely(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => "");
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

async function probeSingleEndpoint(input: {
  readonly provider: ListedModelProviderId;
  readonly protocol: ModelProviderProtocol;
  readonly endpoint: ModelProviderEndpoint;
  readonly apiKey: string;
  readonly modelId: string;
  readonly fetchFn: typeof globalThis.fetch;
  readonly timeoutMs: number;
}): Promise<ProviderProbeResult> {
  const url = buildEndpointUrl(input.endpoint.baseUrl, input.protocol);
  const request = buildProbeRequest({
    provider: input.provider,
    protocol: input.protocol,
    apiKey: input.apiKey,
    modelId: input.modelId,
  });

  let response: Response;
  try {
    response = await input.fetchFn(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(input.timeoutMs),
      headers: request.headers,
      body: request.body,
    });
  } catch {
    return {
      ok: false,
      errorCode: "network_error",
      error: buildProviderProbeError("network_error"),
    };
  }

  if (response.redirected || (response.status >= 300 && response.status < 400)) {
    return {
      ok: false,
      errorCode: "network_error",
      error: buildProviderProbeError("network_error"),
    };
  }

  if (!response.ok) {
    const rawBody = await readResponseBodySafely(response);
    const errorCode = classifyProviderProbeHttpError({
      provider: input.provider,
      httpStatus: response.status,
      rawBody,
    });
    return {
      ok: false,
      errorCode,
      error: buildProviderProbeError(errorCode),
    };
  }

  const parsedBody = await readResponseBodySafely(response);
  const verdict = hasToolCallResponse(parsedBody, input.protocol);
  if (verdict === "ok") {
    return {
      ok: true,
      modelId: input.modelId,
      ...(input.endpoint.region !== undefined && { region: input.endpoint.region }),
    };
  }

  const errorCode: ProviderProbeErrorCode =
    verdict === "tool_unsupported" ? "tool_unsupported" : "network_error";
  return {
    ok: false,
    errorCode,
    error: buildProviderProbeError(errorCode),
  };
}

/**
 * Verify a listed model provider API key before saving (ADR-0070):
 * sends one minimal tool-call request (30s timeout, no retries).
 * Multi-region providers (Kimi) try endpoints in order (`intl` then `cn`) and fall back ONLY on `invalid_key`.
 */
export async function probeModelProvider(
  options: ProviderProbeOptions,
): Promise<ProviderProbeResult> {
  const providerDef = getModelProvider(options.provider);
  const modelId = options.modelId?.trim() || providerDef.recommendedModel;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? PROVIDER_PROBE_TIMEOUT_MS;

  const endpoints: readonly ModelProviderEndpoint[] =
    options.baseUrlOverride !== undefined
      ? [
          {
            baseUrl: options.baseUrlOverride,
            host: new URL(options.baseUrlOverride).host,
            ...(providerDef.endpoints[0]?.region !== undefined && {
              region: providerDef.endpoints[0].region,
            }),
          },
        ]
      : providerDef.endpoints;

  let lastResult: ProviderProbeResult = {
    ok: false,
    errorCode: "network_error",
    error: buildProviderProbeError("network_error"),
  };

  for (let index = 0; index < endpoints.length; index += 1) {
    const endpoint = endpoints[index];
    if (!endpoint) continue;
    const result = await probeSingleEndpoint({
      provider: options.provider,
      protocol: providerDef.protocol,
      endpoint,
      apiKey: options.apiKey,
      modelId,
      fetchFn,
      timeoutMs,
    });
    if (result.ok) return result;
    lastResult = result;
    // Multi-region fallback (Kimi intl -> cn) happens ONLY when the endpoint rejects the key as invalid.
    if (result.errorCode !== "invalid_key") return result;
  }

  return lastResult;
}
