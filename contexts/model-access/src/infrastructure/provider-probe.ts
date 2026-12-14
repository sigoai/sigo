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
import {
  ANTHROPIC_API_VERSION,
  PROVIDER_PROBE_TIMEOUT_MS,
  buildProbeBody,
  buildProbeEndpointUrl,
  hasToolCallResponse,
  readResponseBodySafely,
} from "./probe-http.ts";

export { PROVIDER_PROBE_TIMEOUT_MS };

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
      body: buildProbeBody({ protocol, modelId, maxTokens: 1 }),
    };
  }

  // OpenAI GPT-5 models require max_completion_tokens rather than max_tokens.
  return {
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: buildProbeBody({
      protocol,
      modelId,
      maxTokens: provider === "openai" ? 16 : 1,
      useCompletionTokens: provider === "openai",
    }),
  };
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
  const url = buildProbeEndpointUrl(input.endpoint.baseUrl, input.protocol);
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
    // Transport failures and timeouts normalize to `network_error` without leaking host details.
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
