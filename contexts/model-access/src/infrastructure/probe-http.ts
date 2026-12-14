import { z } from "zod";

import type { ModelProviderProtocol } from "../contract.ts";

/** Default 30-second verification timeout (ADR-0070); probes never retry. */
export const PROVIDER_PROBE_TIMEOUT_MS = 30_000;

export const PROBE_TOOL_NAME = "sigo_probe_echo";
export const ANTHROPIC_API_VERSION = "2023-06-01";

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

/** Build the chat/messages completion URL for a provider or custom endpoint base URL. */
export function buildProbeEndpointUrl(baseUrl: string, protocol: ModelProviderProtocol): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (protocol === "anthropic-messages") {
    if (trimmed.endsWith("/v1/messages")) return trimmed;
    if (trimmed.endsWith("/v1")) return `${trimmed}/messages`;
    return `${trimmed}/v1/messages`;
  }
  return trimmed.endsWith("/chat/completions") ? trimmed : `${trimmed}/chat/completions`;
}

/** Build the minimal dummy-tool request body used to verify provider connectivity and tool calling. */
export function buildProbeBody(input: {
  readonly protocol: ModelProviderProtocol;
  readonly modelId: string;
  readonly maxTokens: number;
  readonly useCompletionTokens?: boolean | undefined;
}): string {
  const { protocol, modelId, maxTokens, useCompletionTokens } = input;
  if (protocol === "anthropic-messages") {
    return JSON.stringify({
      model: modelId,
      max_tokens: maxTokens,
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

  const tokenBudget = useCompletionTokens
    ? { max_completion_tokens: maxTokens }
    : { max_tokens: maxTokens };

  return JSON.stringify({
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
  });
}

/** Inspect a parsed probe response to verify the model answered with a tool call. */
export function hasToolCallResponse(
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

/** Read an HTTP response body as parsed JSON when valid, falling back to raw text for error classification. */
export async function readResponseBodySafely(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => "");
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // Non-JSON upstream responses (for example HTML gateway errors) still provide raw text for HTTP classification.
    return text;
  }
}
