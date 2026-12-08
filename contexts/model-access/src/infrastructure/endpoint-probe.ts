import { z } from "zod";

import type { NormalizedModelError } from "../contract.ts";
import { validateCustomEndpointUrl, type HostLookupFn } from "../domain/endpoint-guard.ts";

export interface EndpointProbeOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly fetchFn?: typeof globalThis.fetch | undefined;
  readonly lookupHost?: HostLookupFn | undefined;
  readonly allowLoopbackForTests?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
}

export type EndpointProbeResult =
  | { readonly ok: true; readonly normalizedUrl: string; readonly resolvedIps: readonly string[] }
  | { readonly ok: false; readonly error: NormalizedModelError };

const PROBE_TOOL_NAME = "sigo_probe_echo";

const chatCompletionToolProbeSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          tool_calls: z
            .array(
              z.object({
                id: z.string().min(1).optional(),
                type: z.literal("function").optional(),
                function: z.object({
                  name: z.string().min(1),
                  arguments: z.union([z.string(), z.record(z.string(), z.unknown())]),
                }),
              }),
            )
            .min(1),
        }),
      }),
    )
    .min(1),
});

function probeError(
  kind: NormalizedModelError["kind"],
  code: string,
  message: string,
  httpStatus?: number,
  detail?: string,
): EndpointProbeResult {
  return {
    ok: false,
    error: {
      kind,
      code,
      message,
      retryable: false,
      billingMode: "custom_https",
      ...(httpStatus !== undefined && { httpStatus }),
      ...(detail !== undefined && { detail }),
    },
  };
}

/**
 * Verify a custom OpenAI-compatible HTTPS endpoint before saving:
 * 1. Enforces SSRF guard (HTTPS only, public DNS/IPs unless `allowLoopbackForTests`).
 * 2. Disables redirects (`redirect: "manual"`) and rejects any 3xx response.
 * 3. Sends a minimal function tool-call probe and rejects models that fail to emit a valid tool call.
 */
export async function probeCustomOpenAiEndpoint(
  options: EndpointProbeOptions,
): Promise<EndpointProbeResult> {
  const validated = await validateCustomEndpointUrl(options.baseUrl, {
    ...(options.lookupHost !== undefined && { lookupHost: options.lookupHost }),
    ...(options.allowLoopbackForTests !== undefined && {
      allowLoopbackForTests: options.allowLoopbackForTests,
    }),
  });
  if (!validated.ok) return validated;

  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const endpointUrl = validated.normalizedUrl.endsWith("/chat/completions")
    ? validated.normalizedUrl
    : `${validated.normalizedUrl}/chat/completions`;

  const timeoutMs = options.timeoutMs ?? 12_000;
  let response: Response;
  try {
    response = await fetchFn(endpointUrl, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify({
        model: options.modelId,
        max_tokens: 64,
        temperature: 0,
        messages: [
          {
            role: "user",
            content: `Call the tool "${PROBE_TOOL_NAME}" with {"ping":"ok"} to confirm tool calling.`,
          },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: PROBE_TOOL_NAME,
              description: "Connectivity and tool-call capability probe.",
              parameters: {
                type: "object",
                properties: {
                  ping: { type: "string" },
                },
                required: ["ping"],
                additionalProperties: false,
              },
            },
          },
        ],
        tool_choice: { type: "function", function: { name: PROBE_TOOL_NAME } },
      }),
    });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return probeError(
      "endpoint_rejected",
      "endpoint_unreachable",
      "Could not reach the custom HTTPS endpoint.",
      undefined,
      detail,
    );
  }

  if (response.redirected || (response.status >= 300 && response.status < 400)) {
    return probeError(
      "endpoint_redirect_rejected",
      "endpoint_redirect_rejected",
      "Custom endpoints must not return HTTP redirects.",
      response.status,
    );
  }

  if (response.status === 401 || response.status === 403) {
    return probeError(
      "auth_failed",
      "endpoint_auth_failed",
      "Custom endpoint rejected the provided API key.",
      response.status,
    );
  }

  if (!response.ok) {
    return probeError(
      "endpoint_rejected",
      "endpoint_http_error",
      `Custom endpoint returned HTTP ${response.status} during capability probe.`,
      response.status,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return probeError(
      "tool_probe_failed",
      "invalid_probe_json",
      "Custom endpoint returned non-JSON output during tool-call capability probe.",
      response.status,
    );
  }

  const parsed = chatCompletionToolProbeSchema.safeParse(body);
  if (!parsed.success) {
    return probeError(
      "tool_probe_failed",
      "tool_call_unsupported",
      `Model "${options.modelId}" failed the required tool-call capability probe.`,
      response.status,
    );
  }

  const firstCall = parsed.data.choices[0]?.message.tool_calls[0];
  if (!firstCall || firstCall.function.name !== PROBE_TOOL_NAME) {
    return probeError(
      "tool_probe_failed",
      "tool_call_mismatch",
      `Model "${options.modelId}" did not invoke the probe tool cleanly.`,
      response.status,
    );
  }

  if (typeof firstCall.function.arguments === "string") {
    try {
      const parsedArgs: unknown = JSON.parse(firstCall.function.arguments);
      if (!parsedArgs || typeof parsedArgs !== "object" || Array.isArray(parsedArgs)) {
        return probeError(
          "tool_probe_failed",
          "tool_call_invalid_arguments",
          `Model "${options.modelId}" emitted non-object tool arguments.`,
          response.status,
        );
      }
    } catch {
      return probeError(
        "tool_probe_failed",
        "tool_call_malformed_json",
        `Model "${options.modelId}" emitted malformed JSON tool arguments.`,
        response.status,
      );
    }
  }

  return {
    ok: true,
    normalizedUrl: validated.normalizedUrl,
    resolvedIps: validated.resolvedIps,
  };
}
