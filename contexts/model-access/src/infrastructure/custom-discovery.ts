import { z } from "zod";

import type {
  ModelProviderProtocol,
  NormalizedModelError,
  ProviderProbeErrorCode,
} from "../contract.ts";
import { validateCustomEndpointUrl, type HostLookupFn } from "../domain/endpoint-guard.ts";
import {
  buildProviderProbeError,
  classifyProviderProbeHttpError,
} from "../domain/provider-probe-errors.ts";
import { PROVIDER_PROBE_TIMEOUT_MS } from "./provider-probe.ts";

const PROBE_TOOL_NAME = "sigo_probe_echo";
const ANTHROPIC_API_VERSION = "2023-06-01";
const DISCOVERY_TIMEOUT_MS = 15_000;

export interface CustomModelsDiscoveryOptions {
  readonly baseUrl: string;
  readonly protocol: ModelProviderProtocol;
  readonly apiKey?: string | undefined;
  readonly fetchFn?: typeof globalThis.fetch | undefined;
  readonly lookupHost?: HostLookupFn | undefined;
  readonly allowLoopbackForTests?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
}

export type CustomModelsDiscoveryResult =
  | {
      readonly ok: true;
      readonly normalizedUrl: string;
      readonly models: readonly string[];
    }
  | {
      readonly ok: false;
      readonly errorCode: string;
      readonly error: NormalizedModelError;
    };

export interface CustomEndpointProbeOptions {
  readonly baseUrl: string;
  readonly protocol: ModelProviderProtocol;
  readonly apiKey?: string | undefined;
  readonly modelId: string;
  readonly fetchFn?: typeof globalThis.fetch | undefined;
  readonly lookupHost?: HostLookupFn | undefined;
  readonly allowLoopbackForTests?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
}

export type CustomEndpointProbeResult =
  | {
      readonly ok: true;
      readonly normalizedUrl: string;
      readonly displayName: string;
      readonly resolvedIps: readonly string[];
    }
  | {
      readonly ok: false;
      readonly errorCode: string;
      readonly error: NormalizedModelError;
    };

const modelsListItemSchema = z.object({
  id: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1).optional(),
});

const modelsListPayloadSchema = z.object({
  data: z.array(modelsListItemSchema).optional(),
  models: z.array(modelsListItemSchema).optional(),
});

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

function buildCustomModelsUrl(normalizedUrl: string, protocol: ModelProviderProtocol): string {
  const trimmed = normalizedUrl.replace(/\/+$/, "");
  if (protocol === "anthropic-messages") {
    if (trimmed.endsWith("/v1/models")) return trimmed;
    if (trimmed.endsWith("/v1/messages")) {
      return `${trimmed.slice(0, -"/messages".length)}/models`;
    }
    if (trimmed.endsWith("/v1")) return `${trimmed}/models`;
    return `${trimmed}/v1/models`;
  }
  if (trimmed.endsWith("/models")) return trimmed;
  if (trimmed.endsWith("/chat/completions")) {
    return `${trimmed.slice(0, -"/chat/completions".length)}/models`;
  }
  return `${trimmed}/models`;
}

function buildCustomProbeUrl(normalizedUrl: string, protocol: ModelProviderProtocol): string {
  const trimmed = normalizedUrl.replace(/\/+$/, "");
  if (protocol === "anthropic-messages") {
    if (trimmed.endsWith("/v1/messages")) return trimmed;
    if (trimmed.endsWith("/v1")) return `${trimmed}/messages`;
    return `${trimmed}/v1/messages`;
  }
  return trimmed.endsWith("/chat/completions") ? trimmed : `${trimmed}/chat/completions`;
}

function buildAuthHeaders(
  protocol: ModelProviderProtocol,
  apiKey: string | undefined,
  includeJsonContentType: boolean,
): Record<string, string> {
  const trimmedKey = apiKey?.trim() ?? "";
  const headers: Record<string, string> = {};
  if (includeJsonContentType) {
    headers["Content-Type"] = "application/json";
  }
  if (protocol === "anthropic-messages") {
    headers["anthropic-version"] = ANTHROPIC_API_VERSION;
    if (trimmedKey.length > 0) {
      headers["x-api-key"] = trimmedKey;
    }
  } else if (trimmedKey.length > 0) {
    headers.Authorization = `Bearer ${trimmedKey}`;
  }
  return headers;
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

function redirectRejectedError(httpStatus: number): NormalizedModelError {
  return {
    kind: "endpoint_redirect_rejected",
    code: "endpoint_redirect_rejected",
    message: "Custom endpoints must not return HTTP redirects.",
    retryable: false,
    billingMode: "custom_https",
    httpStatus,
  };
}

function extractModelIds(payload: unknown): readonly string[] {
  const parsed = modelsListPayloadSchema.safeParse(payload);
  if (!parsed.success) return [];
  const rawItems = parsed.data.data ?? parsed.data.models ?? [];
  const seen = new Set<string>();
  const models: string[] = [];
  for (const item of rawItems) {
    const id = (item.id ?? item.name ?? "").trim();
    if (!id || id.length > 200 || seen.has(id)) continue;
    seen.add(id);
    models.push(id);
  }
  return models;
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

function buildProbePayload(protocol: ModelProviderProtocol, modelId: string): string {
  if (protocol === "anthropic-messages") {
    return JSON.stringify({
      model: modelId,
      max_tokens: 64,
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
    });
  }

  return JSON.stringify({
    model: modelId,
    max_tokens: 64,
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
  });
}

/**
 * Fetch live `/models` from an SSRF-validated custom OpenAI- or Anthropic-compatible HTTPS endpoint.
 * API key is optional; redirects are rejected; raw upstream error bodies are never forwarded.
 */
export async function discoverCustomEndpointModels(
  options: CustomModelsDiscoveryOptions,
): Promise<CustomModelsDiscoveryResult> {
  const validated = await validateCustomEndpointUrl(options.baseUrl, {
    ...(options.lookupHost !== undefined && { lookupHost: options.lookupHost }),
    ...(options.allowLoopbackForTests !== undefined && {
      allowLoopbackForTests: options.allowLoopbackForTests,
    }),
  });
  if (!validated.ok) {
    return { ok: false, errorCode: validated.error.code, error: validated.error };
  }

  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DISCOVERY_TIMEOUT_MS;
  const url = buildCustomModelsUrl(validated.normalizedUrl, options.protocol);
  const headers = buildAuthHeaders(options.protocol, options.apiKey, false);

  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers,
    });
  } catch {
    return {
      ok: false,
      errorCode: "network_error",
      error: buildProviderProbeError("network_error", "custom_https"),
    };
  }

  if (response.redirected || (response.status >= 300 && response.status < 400)) {
    const error = redirectRejectedError(response.status);
    return { ok: false, errorCode: error.code, error };
  }

  if (!response.ok) {
    const rawBody = await readResponseBodySafely(response);
    const errorCode = classifyProviderProbeHttpError({
      provider: options.protocol === "anthropic-messages" ? "anthropic" : "openai",
      httpStatus: response.status,
      rawBody,
    });
    return {
      ok: false,
      errorCode,
      error: buildProviderProbeError(errorCode, "custom_https"),
    };
  }

  const parsedBody = await readResponseBodySafely(response);
  return {
    ok: true,
    normalizedUrl: validated.normalizedUrl,
    models: extractModelIds(parsedBody),
  };
}

/**
 * Verify a custom OpenAI- or Anthropic-compatible HTTPS endpoint before saving (ADR-0070):
 * 1. Enforces SSRF / HTTPS guard via `validateCustomEndpointUrl`.
 * 2. Disables redirects and sends one dummy-tool request (30s timeout, no retries, optional API key).
 * 3. Rejects models that answer without tool calls (`tool_unsupported`).
 */
export async function probeCustomEndpoint(
  options: CustomEndpointProbeOptions,
): Promise<CustomEndpointProbeResult> {
  const validated = await validateCustomEndpointUrl(options.baseUrl, {
    ...(options.lookupHost !== undefined && { lookupHost: options.lookupHost }),
    ...(options.allowLoopbackForTests !== undefined && {
      allowLoopbackForTests: options.allowLoopbackForTests,
    }),
  });
  if (!validated.ok) {
    return { ok: false, errorCode: validated.error.code, error: validated.error };
  }

  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? PROVIDER_PROBE_TIMEOUT_MS;
  const url = buildCustomProbeUrl(validated.normalizedUrl, options.protocol);
  const headers = buildAuthHeaders(options.protocol, options.apiKey, true);
  const body = buildProbePayload(options.protocol, options.modelId);

  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers,
      body,
    });
  } catch {
    return {
      ok: false,
      errorCode: "network_error",
      error: buildProviderProbeError("network_error", "custom_https"),
    };
  }

  if (response.redirected || (response.status >= 300 && response.status < 400)) {
    const error = redirectRejectedError(response.status);
    return { ok: false, errorCode: error.code, error };
  }

  if (!response.ok) {
    const rawBody = await readResponseBodySafely(response);
    const errorCode = classifyProviderProbeHttpError({
      provider: options.protocol === "anthropic-messages" ? "anthropic" : "openai",
      httpStatus: response.status,
      rawBody,
    });
    return {
      ok: false,
      errorCode,
      error: buildProviderProbeError(errorCode, "custom_https"),
    };
  }

  const parsedBody = await readResponseBodySafely(response);
  const verdict = hasToolCallResponse(parsedBody, options.protocol);
  if (verdict === "ok") {
    return {
      ok: true,
      normalizedUrl: validated.normalizedUrl,
      displayName: new URL(validated.normalizedUrl).host,
      resolvedIps: validated.resolvedIps,
    };
  }

  const errorCode: ProviderProbeErrorCode =
    verdict === "tool_unsupported" ? "tool_unsupported" : "network_error";
  return {
    ok: false,
    errorCode,
    error: buildProviderProbeError(errorCode, "custom_https"),
  };
}
