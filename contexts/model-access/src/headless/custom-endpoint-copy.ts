import type { CustomModelDiscoveryStatus } from "./add-provider-flow.ts";

function hostOf(url: string | undefined, fallback: string): string {
  if (!url) return fallback;
  try {
    return new URL(url).host;
  } catch {
    // Non-URL strings fall back to the caller's safe display label.
    return fallback;
  }
}

/** Static copy for the `DeskAddProvider` `step=custom` screen (Decision 0132). */
export const CUSTOM_ENDPOINT_COPY = {
  lead: "Any server that speaks the OpenAI or Anthropic API, such as Ollama, LM Studio, vLLM or a company gateway. The model must support tool calls.",
  baseUrlLabel: "Base URL",
  baseUrlPlaceholder: "https://llm.internal.example.com/v1",
  protocolLabel: "Speaks",
  openAiOption: "OpenAI API",
  anthropicOption: "Anthropic API",
  apiKeyLabel: "API key",
  apiKeyOptional: "· optional",
  apiKeyPlaceholder: "Paste your key (optional)",
  modelLabel: "Model",
  manualModelPlaceholder: "Enter a model ID (for example qwen2.5-coder:32b)",
  manualFallbackNote: "Couldn't load a model list from this endpoint. Enter a model ID manually.",
} as const;

/** Build the muted suffix shown beside the `Model` label in the Custom endpoint step. */
export function customEndpointModelCountLabel(
  status: CustomModelDiscoveryStatus,
  modelCount: number,
): string | null {
  if (status === "loading") return "· loading…";
  if (status === "loaded" && modelCount > 0) return `· ${modelCount} found`;
  if (status === "error" || (status === "loaded" && modelCount === 0)) return "· enter manually";
  return null;
}

export interface CustomEndpointErrorPresentation {
  readonly tone: "danger" | "attention";
  readonly outlineBaseUrl: boolean;
  readonly outlineApiKey: boolean;
  readonly title: string;
  readonly body: string;
}

/** Map a custom endpoint verification or SSRF error code to a single-line Decision 0132 alert. */
export function getCustomEndpointErrorPresentation(input: {
  readonly errorCode: string;
  readonly message?: string | null | undefined;
  readonly modelId: string;
  readonly baseUrl: string;
  readonly computerName: string;
}): CustomEndpointErrorPresentation {
  const endpointHost = hostOf(input.baseUrl, "this endpoint");
  const modelLabel = input.modelId || "This model";

  switch (input.errorCode) {
    case "https_required":
      return {
        tone: "danger",
        outlineBaseUrl: true,
        outlineApiKey: false,
        title: "Custom endpoints must use HTTPS",
        body: "Plain HTTP URLs are rejected. Use an https:// endpoint URL.",
      };
    case "invalid_endpoint_url":
    case "invalid_endpoint_host":
    case "endpoint_userinfo_forbidden":
      return {
        tone: "danger",
        outlineBaseUrl: true,
        outlineApiKey: false,
        title: "Check the Base URL",
        body: input.message ?? "Enter a valid HTTPS endpoint URL without embedded credentials.",
      };
    case "private_ip_rejected":
    case "private_endpoint_rejected":
    case "endpoint_redirect_rejected":
      return {
        tone: "danger",
        outlineBaseUrl: true,
        outlineApiKey: false,
        title: "This endpoint address isn't allowed",
        body:
          input.message ??
          "Custom endpoints must resolve to a public HTTPS host and must not redirect.",
      };
    case "invalid_key":
      return {
        tone: "danger",
        outlineBaseUrl: false,
        outlineApiKey: true,
        title: `${endpointHost} didn't accept this key`,
        body: "Check your API key, or leave it blank if this server doesn't require authentication.",
      };
    case "tool_unsupported":
      return {
        tone: "attention",
        outlineBaseUrl: false,
        outlineApiKey: false,
        title: `${modelLabel} answered without calling tools`,
        body: "Bots need tool calls to work. Choose another model on this endpoint that supports tool calling.",
      };
    case "model_unavailable":
      return {
        tone: "attention",
        outlineBaseUrl: false,
        outlineApiKey: false,
        title: `${endpointHost} doesn't serve ${modelLabel}`,
        body: "Pick a different model from the list or verify the model ID on your server.",
      };
    case "rate_limited":
      return {
        tone: "attention",
        outlineBaseUrl: false,
        outlineApiKey: false,
        title: `${endpointHost} is rate-limiting requests`,
        body: "Try again in a moment; nothing was saved.",
      };
    case "out_of_credit":
      return {
        tone: "attention",
        outlineBaseUrl: false,
        outlineApiKey: false,
        title: "This endpoint reported no credit left",
        body: "Check billing on your gateway, then try again.",
      };
    default:
      return {
        tone: "attention",
        outlineBaseUrl: false,
        outlineApiKey: false,
        title: `Couldn't reach ${endpointHost}`,
        body: `${input.computerName} got no valid response. Check the URL, API format, and network, then try again.`,
      };
  }
}
