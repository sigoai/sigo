import {
  subscriptionKeyForCli,
  type DetectedCliAgent,
  type ModelAccessMode,
  type ModelCredentialSummary,
  type ModelSlotTarget,
  type NormalizedModelError,
} from "../contract.ts";

const QUOTA_PATTERNS: readonly RegExp[] = [
  /5[- ]hour\s+(?:usage|quota|rate)\s+limit/i,
  /weekly\s+(?:usage|quota|rate)\s+limit/i,
  /usage\s+limit\s+reached/i,
  /quota\s+(?:exhausted|exceeded|window|limit)/i,
  /subscription\s+(?:limit|quota)/i,
  /insufficient_quota/i,
  /hit\s+your\s+(?:usage|message|rate)\s+limit/i,
];

const AUTH_PATTERNS: readonly RegExp[] = [
  /invalid[_ ]api[_ ]key/i,
  /authentication[_ ]error/i,
  /unauthorized/i,
  /forbidden/i,
  /token\s+expired/i,
  /not\s+logged\s+in/i,
  /please\s+sign\s+in/i,
];

const RATE_LIMIT_PATTERNS: readonly RegExp[] = [
  /rate[_ ]limit/i,
  /too\s+many\s+requests/i,
  /\b429\b/,
];

/** Attempt to extract an epoch-ms `resetsAt` timestamp from a quota error message or structured metadata. */
export function parseQuotaResetTimestamp(
  text: string,
  now: number = Date.now(),
): number | undefined {
  // ISO-8601 timestamp (e.g. "resets at 2026-12-05T14:00:00Z").
  const isoMatch = /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))/.exec(
    text,
  );
  if (isoMatch?.[1]) {
    const parsed = Date.parse(isoMatch[1]);
    if (Number.isFinite(parsed)) return parsed;
  }

  // Relative duration (e.g. "try again in 45 minutes" or "resets in 2 hours").
  const relMatch =
    /(?:resets?|retry|try\s+again)\s+in\s+(\d+)\s*(s|sec|seconds?|m|min|minutes?|h|hr|hours?)\b/i.exec(
      text,
    );
  if (relMatch?.[1] && relMatch[2]) {
    const amount = Number.parseInt(relMatch[1], 10);
    const unit = relMatch[2].toLowerCase();
    if (Number.isFinite(amount) && amount > 0) {
      if (unit.startsWith("h")) return now + amount * 3_600_000;
      if (unit.startsWith("m")) return now + amount * 60_000;
      return now + amount * 1_000;
    }
  }

  return undefined;
}

/** Check whether a raw stderr/status/error string indicates a subscription rolling quota exhaustion. */
export function isQuotaExhaustionMessage(text: string): boolean {
  return QUOTA_PATTERNS.some((pattern) => pattern.test(text));
}

function readOptionalNumber(value: unknown, key: string): number | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = Reflect.get(value, key);
  return typeof candidate === "number" && Number.isFinite(candidate) ? candidate : undefined;
}

function readOptionalString(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = Reflect.get(value, key);
  return typeof candidate === "string" ? candidate : undefined;
}

/**
 * Normalize raw HTTP, SDK, or CLI subprocess errors into a typed `NormalizedModelError` preserving
 * `billingMode` so callers never silently fall back across billing boundaries.
 */
export function normalizeModelError(
  error: unknown,
  billingMode: ModelAccessMode,
  now: number = Date.now(),
): NormalizedModelError {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : (readOptionalString(error, "message") ?? "Model request failed.");
  const httpStatus = readOptionalNumber(error, "httpStatus") ?? readOptionalNumber(error, "status");
  const explicitResetsAt = readOptionalNumber(error, "resetsAt");
  const explicitCode = readOptionalString(error, "code");

  if (
    explicitCode === "quota_exhausted" ||
    isQuotaExhaustionMessage(message) ||
    (billingMode === "subscription_cli" && httpStatus === 429)
  ) {
    const resetsAt = explicitResetsAt ?? parseQuotaResetTimestamp(message, now);
    return {
      kind: "quota_exhausted",
      code: "quota_exhausted",
      message,
      retryable: true,
      billingMode,
      ...(resetsAt !== undefined && { resetsAt }),
      ...(httpStatus !== undefined && { httpStatus }),
    };
  }

  if (
    explicitCode === "auth_failed" ||
    httpStatus === 401 ||
    httpStatus === 403 ||
    AUTH_PATTERNS.some((pattern) => pattern.test(message))
  ) {
    return {
      kind: "auth_failed",
      code: "auth_failed",
      message,
      retryable: false,
      billingMode,
      ...(httpStatus !== undefined && { httpStatus }),
    };
  }

  if (explicitCode === "circuit_open") {
    return {
      kind: "circuit_open",
      code: "circuit_open",
      message,
      retryable: true,
      billingMode,
      ...(explicitResetsAt !== undefined && { resetsAt: explicitResetsAt }),
    };
  }

  if (httpStatus === 429 || RATE_LIMIT_PATTERNS.some((pattern) => pattern.test(message))) {
    const resetsAt = explicitResetsAt ?? parseQuotaResetTimestamp(message, now);
    return {
      kind: "rate_limited",
      code: "rate_limited",
      message,
      retryable: true,
      billingMode,
      ...(resetsAt !== undefined && { resetsAt }),
      ...(httpStatus !== undefined && { httpStatus }),
    };
  }

  return {
    kind: "transient",
    code: explicitCode ?? "model_request_failed",
    message,
    retryable: httpStatus === undefined || httpStatus >= 500,
    billingMode,
    ...(httpStatus !== undefined && { httpStatus }),
  };
}

export interface SlotResolutionContext {
  readonly credentials: readonly ModelCredentialSummary[];
  readonly detectedClis: readonly DetectedCliAgent[];
  readonly hostedConfigured: boolean;
  readonly hostedCircuitOpen: boolean;
  readonly exhaustedSubscriptions: ReadonlySet<string>;
}

export type SlotResolutionResult =
  | {
      readonly ok: true;
      readonly target: ModelSlotTarget;
      readonly credential?: ModelCredentialSummary | undefined;
      readonly cliAgent?: DetectedCliAgent | undefined;
    }
  | { readonly ok: false; readonly error: NormalizedModelError };

/**
 * Resolve a `ModelSlotTarget` strictly within its configured billing mode.
 * Never falls back silently from `subscription_cli` -> `byok_api` -> `hosted` or vice versa (ADR-0032).
 */
export function resolveEffectiveSlotTarget(
  target: ModelSlotTarget,
  context: SlotResolutionContext,
): SlotResolutionResult {
  if (target.mode === "byok_api" || target.mode === "custom_https") {
    const credential = target.credentialId
      ? context.credentials.find((item) => item.id === target.credentialId)
      : context.credentials.find(
          (item) => item.mode === target.mode && item.provider === target.provider,
        );
    if (!credential) {
      return {
        ok: false,
        error: {
          kind: "credential_missing",
          code: "credential_missing",
          message: `Configured ${target.mode === "custom_https" ? "custom HTTPS endpoint" : "BYOK API"} credential is missing. Update Model settings instead of falling back to another billing mode.`,
          retryable: false,
          billingMode: target.mode,
        },
      };
    }
    return { ok: true, target, credential };
  }

  if (target.mode === "subscription_cli") {
    const cliKind = target.cliKind ?? "claude-code";
    const subscriptionKey = subscriptionKeyForCli(cliKind);
    if (context.exhaustedSubscriptions.has(subscriptionKey)) {
      return {
        ok: false,
        error: {
          kind: "quota_exhausted",
          code: "quota_exhausted",
          message: `Subscription quota exhausted for ${cliKind}. Waiting for quota window reset without switching billing modes.`,
          retryable: true,
          billingMode: "subscription_cli",
        },
      };
    }
    const cliAgent = context.detectedClis.find((item) => item.id === cliKind);
    if (!cliAgent || !cliAgent.detected) {
      return {
        ok: false,
        error: {
          kind: "cli_unavailable",
          code: "cli_unavailable",
          message: `Personal subscription CLI "${cliKind}" is not detected on this computer.`,
          retryable: false,
          billingMode: "subscription_cli",
        },
      };
    }
    return { ok: true, target, cliAgent };
  }

  // Hosted mode.
  if (!context.hostedConfigured) {
    return {
      ok: false,
      error: {
        kind: "billing_disabled",
        code: "hosted_not_configured",
        message: "Sigo Hosted model routing is not enabled on this environment.",
        retryable: false,
        billingMode: "hosted",
      },
    };
  }
  if (context.hostedCircuitOpen) {
    return {
      ok: false,
      error: {
        kind: "circuit_open",
        code: "hosted_circuit_open",
        message:
          "Hosted model routing is temporarily paused by circuit breaker after repeated failures.",
        retryable: true,
        billingMode: "hosted",
      },
    };
  }
  return { ok: true, target };
}
