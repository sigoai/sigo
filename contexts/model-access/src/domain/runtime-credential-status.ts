import type { ByokProviderId, ModelCredentialStatus } from "../contract.ts";
import { ModelAccessError } from "./model-access-error.ts";
import { classifyProviderProbeHttpError } from "./provider-probe-errors.ts";

/** Credential health transitions triggered by a live provider turn failure (ADR-0070). */
export type RuntimeCredentialHealthUpdate = Extract<
  ModelCredentialStatus,
  "invalid_key" | "out_of_credit"
>;

const HTTP_STATUS_IN_MESSAGE_PATTERN =
  /(?:^|\b(?:http|status(?:\s+code)?|error)[:\s]+)(400|401|402|403|404|429|500|502|503|504|529)\b/i;

const LEADING_STATUS_PATTERN = /^\s*(?:error:\s*)?(400|401|402|403|404|429|500|502|503|504|529)\b/i;

const OUT_OF_CREDIT_TEXT_PATTERN =
  /insufficient_quota|exceeded_current_quota_error|exceeded your current quota|credit balance is too low|insufficient[_ ]balance|insufficient[_ ]credits?|insufficient[_ ]funds|out[_ ]of[_ ]credits?|more credits|add credits?|purchase credits?|billing_hard_limit_reached|account_deactivated_billing|payment[_ ]required|not enough balance|recharge/i;

const INVALID_KEY_TEXT_PATTERN =
  /api_key_invalid|invalid_api_key|invalid_authentication_error|authentication_error|api key not valid|incorrect api key|invalid x-api-key|invalid api key|key (?:was |has been )?(?:revoked|expired)|unauthorized/i;

const RATE_LIMIT_TEXT_PATTERN = /rate_limit|too many requests|overloaded_error/i;

function readNumericStatus(value: unknown): number | undefined {
  if (!value || typeof value !== "object") return undefined;
  for (const key of ["httpStatus", "status", "statusCode"]) {
    const candidate = Reflect.get(value, key);
    if (
      typeof candidate === "number" &&
      Number.isInteger(candidate) &&
      candidate >= 100 &&
      candidate <= 599
    ) {
      return candidate;
    }
  }
  const nested = Reflect.get(value, "cause");
  if (nested && typeof nested === "object" && nested !== value) {
    return readNumericStatus(nested);
  }
  return undefined;
}

function readMessageText(error: unknown, detail: string | undefined): string {
  const parts: string[] = [];
  if (error instanceof Error && error.message.trim().length > 0) {
    parts.push(error.message.trim());
  } else if (typeof error === "string" && error.trim().length > 0) {
    parts.push(error.trim());
  } else if (error && typeof error === "object") {
    const msg = Reflect.get(error, "message");
    if (typeof msg === "string" && msg.trim().length > 0) {
      parts.push(msg.trim());
    }
  }
  if (detail && detail.trim().length > 0 && !parts.includes(detail.trim())) {
    parts.push(detail.trim());
  }
  return parts.join(" ").trim();
}

function extractEmbeddedJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    // Not a complete JSON object; fall back to plain text classification.
    return undefined;
  }
}

function extractRawBody(error: unknown, combinedText: string): unknown {
  if (error && typeof error === "object") {
    const nestedError = Reflect.get(error, "error");
    if (nestedError && typeof nestedError === "object") {
      return { error: nestedError };
    }
    const body = Reflect.get(error, "body");
    if (body !== undefined) return body;
    const code = Reflect.get(error, "code");
    const type = Reflect.get(error, "type");
    if (typeof code === "string" || typeof type === "string") {
      return {
        error: {
          ...(typeof code === "string" && { code }),
          ...(typeof type === "string" && { type }),
          message: combinedText,
        },
      };
    }
  }
  return extractEmbeddedJson(combinedText) ?? combinedText;
}

function inferHttpStatusFromText(text: string): number | undefined {
  const leading = LEADING_STATUS_PATTERN.exec(text);
  if (leading?.[1]) return Number.parseInt(leading[1], 10);
  const inline = HTTP_STATUS_IN_MESSAGE_PATTERN.exec(text);
  if (inline?.[1]) return Number.parseInt(inline[1], 10);
  return undefined;
}

/**
 * Classify a live Bot or Routine turn failure for a saved API key or custom endpoint credential
 * into a health transition (`invalid_key` or `out_of_credit`), or `null` when the failure is
 * unrelated to credential health (for example rate limiting, model not found, or transient 5xx).
 */
export function classifyRuntimeCredentialFailure(input: {
  readonly provider: ByokProviderId;
  readonly error?: unknown;
  readonly detail?: string | undefined;
}): RuntimeCredentialHealthUpdate | null {
  // Refusals raised locally by `resolveBotModel` must not overwrite an existing status.
  if (input.error instanceof ModelAccessError) {
    return null;
  }

  const combinedText = readMessageText(input.error, input.detail);
  const httpStatus = readNumericStatus(input.error) ?? inferHttpStatusFromText(combinedText);
  const rawBody = extractRawBody(input.error, combinedText);

  if (httpStatus !== undefined) {
    const classified = classifyProviderProbeHttpError({
      provider: input.provider,
      httpStatus,
      rawBody,
    });
    if (classified === "invalid_key" || classified === "out_of_credit") {
      return classified;
    }
    return null;
  }

  // No HTTP status available: classify only on unambiguous provider billing/auth error signatures.
  if (OUT_OF_CREDIT_TEXT_PATTERN.test(combinedText)) {
    return "out_of_credit";
  }
  if (INVALID_KEY_TEXT_PATTERN.test(combinedText)) {
    return "invalid_key";
  }
  if (RATE_LIMIT_TEXT_PATTERN.test(combinedText)) {
    return null;
  }
  return null;
}
