import type {
  ListedModelProviderId,
  ModelAccessMode,
  NormalizedModelError,
  ProviderProbeErrorCode,
} from "../contract.ts";

interface ExtractedProviderError {
  readonly code: string;
  readonly type: string;
  readonly status: string;
  readonly message: string;
}

function readStringField(obj: unknown, key: string): string {
  if (!obj || typeof obj !== "object") return "";
  const value = Reflect.get(obj, key);
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

/**
 * Extract structured provider error tokens from an arbitrary JSON or text body.
 * The extracted text is used only for classification and is NEVER forwarded to clients.
 */
function extractProviderError(rawBody: unknown): ExtractedProviderError {
  if (typeof rawBody === "string") {
    return { code: "", type: "", status: "", message: rawBody };
  }
  const candidate = Array.isArray(rawBody) ? rawBody[0] : rawBody;
  if (!candidate || typeof candidate !== "object") {
    return { code: "", type: "", status: "", message: "" };
  }
  const nested = Reflect.get(candidate, "error");
  const source = nested && typeof nested === "object" ? nested : candidate;
  const details = Reflect.get(source, "details");
  let detailReason = "";
  if (Array.isArray(details)) {
    for (const item of details) {
      const reason = readStringField(item, "reason");
      if (reason) {
        detailReason = reason;
        break;
      }
    }
  }
  return {
    code: readStringField(source, "code") || detailReason,
    type: readStringField(source, "type") || readStringField(candidate, "type"),
    status: readStringField(source, "status"),
    message: readStringField(source, "message") || readStringField(candidate, "message"),
  };
}

const OUT_OF_CREDIT_CODE_PATTERN =
  /insufficient_quota|exceeded_current_quota_error|insufficient_balance|insufficient_credit|out_of_credit|billing_hard_limit_reached|account_deactivated_billing|payment_required/i;

const OUT_OF_CREDIT_MESSAGE_PATTERN =
  /credit balance is too low|insufficient[_ ]quota|exceeded your current quota|exceeded_current_quota_error|insufficient\s+(?:balance|credits?|funds)|out of credits?|more credits|add credits?|purchase credits?|payment required|billing hard limit|recharge|not enough balance/i;

const INVALID_KEY_PATTERN =
  /api_key_invalid|invalid_api_key|invalid_authentication_error|authentication_error|api key not valid|incorrect api key|invalid x-api-key|invalid api key|unauthorized/i;

const MODEL_UNAVAILABLE_CODE_PATTERN = /model_not_found|not_found_error/i;

const MODEL_UNAVAILABLE_MESSAGE_PATTERN =
  /model\b.{0,50}\b(?:not found|does not exist|not available|unavailable|not supported|tier|permission|access)|does not have access to (?:the )?model|unknown model|invalid model/i;

const TOOL_UNSUPPORTED_MESSAGE_PATTERN =
  /tools?\b.{0,50}\b(?:not supported|unsupported|not allowed|disabled)|function calling.{0,40}not supported|does not support (?:tools|function)/i;

const RATE_LIMIT_CODE_PATTERN = /rate_limit|too_many_requests|overloaded_error/i;

/**
 * Classify a non-2xx provider HTTP response into one of the six canonical ADR-0070 probe error
 * codes (`invalid_key`, `out_of_credit`, `rate_limited`, `model_unavailable`, `tool_unsupported`,
 * `network_error`). Raw provider error text is inspected locally and never returned.
 */
export function classifyProviderProbeHttpError(input: {
  readonly provider: ListedModelProviderId;
  readonly httpStatus: number;
  readonly rawBody: unknown;
}): ProviderProbeErrorCode {
  const { httpStatus, rawBody } = input;
  const extracted = extractProviderError(rawBody);
  const codeAndType = `${extracted.code} ${extracted.type} ${extracted.status}`;
  const message = extracted.message;

  // 1. Out of credit: checked before 429/400/403 because OpenAI/Kimi use 429 and Anthropic uses 400.
  if (
    httpStatus === 402 ||
    OUT_OF_CREDIT_CODE_PATTERN.test(codeAndType) ||
    OUT_OF_CREDIT_MESSAGE_PATTERN.test(message)
  ) {
    return "out_of_credit";
  }

  // 2. Invalid key: 401, most 403s, and Google Gemini's 400 API_KEY_INVALID.
  if (httpStatus === 401) {
    return "invalid_key";
  }
  if (httpStatus === 403) {
    if (
      MODEL_UNAVAILABLE_CODE_PATTERN.test(codeAndType) ||
      MODEL_UNAVAILABLE_MESSAGE_PATTERN.test(message)
    ) {
      return "model_unavailable";
    }
    return "invalid_key";
  }
  if (
    httpStatus === 400 &&
    (INVALID_KEY_PATTERN.test(codeAndType) || INVALID_KEY_PATTERN.test(message))
  ) {
    return "invalid_key";
  }

  // 3. Rate limited: 429 (non-quota) and Anthropic 529 overloaded.
  if (httpStatus === 429 || httpStatus === 529 || RATE_LIMIT_CODE_PATTERN.test(codeAndType)) {
    return "rate_limited";
  }

  // 4. Model unavailable: 404 or explicit model/tier access errors on 400.
  if (
    httpStatus === 404 ||
    MODEL_UNAVAILABLE_CODE_PATTERN.test(codeAndType) ||
    MODEL_UNAVAILABLE_MESSAGE_PATTERN.test(message)
  ) {
    return "model_unavailable";
  }

  // 5. Tool unsupported: explicit 400/422 refusal when tools/tool_choice are sent.
  if (
    (httpStatus === 400 || httpStatus === 422) &&
    TOOL_UNSUPPORTED_MESSAGE_PATTERN.test(message)
  ) {
    return "tool_unsupported";
  }

  // 6. Upstream 5xx, redirects, or unclassifiable transport errors.
  return "network_error";
}

/**
 * Build a sanitized `NormalizedModelError` for a provider probe failure.
 * Never includes raw provider error bodies or secret key material.
 */
export function buildProviderProbeError(
  code: ProviderProbeErrorCode,
  billingMode: ModelAccessMode = "byok_api",
): NormalizedModelError {
  switch (code) {
    case "invalid_key":
      return {
        kind: "auth_failed",
        code: "invalid_key",
        message: "The provider did not accept this API key.",
        retryable: false,
        billingMode,
      };
    case "out_of_credit":
      return {
        kind: "billing_disabled",
        code: "out_of_credit",
        message: "This API key has no credit left.",
        retryable: false,
        billingMode,
      };
    case "rate_limited":
      return {
        kind: "rate_limited",
        code: "rate_limited",
        message: "The provider is rate-limiting requests for this API key.",
        retryable: true,
        billingMode,
      };
    case "model_unavailable":
      return {
        kind: "invalid_request",
        code: "model_unavailable",
        message: "This API key cannot use the selected model.",
        retryable: false,
        billingMode,
      };
    case "tool_unsupported":
      return {
        kind: "tool_probe_failed",
        code: "tool_unsupported",
        message: "The model answered without calling tools.",
        retryable: false,
        billingMode,
      };
    case "network_error":
      return {
        kind: "transient",
        code: "network_error",
        message: "Could not reach the provider within 30 seconds.",
        retryable: true,
        billingMode,
      };
  }
}
