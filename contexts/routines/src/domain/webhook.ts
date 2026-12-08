import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { wrapUntrustedContent } from "@sigo/bot-tooling";

const DEFAULT_HMAC_HEADERS = [
  "x-hub-signature-256",
  "x-sigo-signature-256",
  "x-signature-256",
  "x-webhook-signature",
] as const;

const DEDUP_HEADERS = [
  "x-github-delivery",
  "x-webhook-id",
  "x-sigo-delivery-id",
  "idempotency-key",
  "x-request-id",
] as const;

function lookupHeaderCaseInsensitive(
  headers: Readonly<Record<string, string>>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

/**
 * Verify an inbound webhook HMAC-SHA256 signature in constant time.
 * Accepts both `"sha256=<hex>"` (GitHub/Linear/Stripe-style) and raw `"<hex>"`.
 * Always fails closed on missing header, malformed hex, or digest mismatch.
 */
export function verifyWebhookHmac(input: {
  readonly rawBody: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  readonly secret: string;
  readonly headerName?: string | undefined;
  readonly algorithm?: "sha256" | undefined;
}): { readonly ok: boolean; readonly reason?: string | undefined } {
  const algorithm = input.algorithm ?? "sha256";
  let providedHeaderValue: string | undefined;

  if (input.headerName) {
    providedHeaderValue = lookupHeaderCaseInsensitive(input.headers, input.headerName);
  } else {
    for (const candidate of DEFAULT_HMAC_HEADERS) {
      const value = lookupHeaderCaseInsensitive(input.headers, candidate);
      if (value !== undefined) {
        providedHeaderValue = value;
        break;
      }
    }
  }

  if (!providedHeaderValue) {
    return { ok: false, reason: "missing_hmac_header" };
  }

  const trimmed = providedHeaderValue.trim();
  const hexCandidate = trimmed.toLowerCase().startsWith(`${algorithm}=`)
    ? trimmed.slice(algorithm.length + 1).trim()
    : trimmed;

  if (!/^[0-9a-fA-F]{64}$/.test(hexCandidate)) {
    return { ok: false, reason: "malformed_hmac_signature" };
  }

  const expectedHex = createHmac(algorithm, input.secret).update(input.rawBody).digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const providedBuf = Buffer.from(hexCandidate.toLowerCase(), "hex");

  if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
    return { ok: false, reason: "invalid_hmac_signature" };
  }

  return { ok: true };
}

/**
 * Derive a deterministic deduplication key for an inbound webhook delivery so provider
 * retries with the same delivery header (or identical deliveryId) execute at most once.
 */
export function extractWebhookDedupKey(
  deliveryId: string,
  headers: Readonly<Record<string, string>>,
  rawBody?: Uint8Array,
): string {
  for (const name of DEDUP_HEADERS) {
    const val = lookupHeaderCaseInsensitive(headers, name)?.trim();
    if (val && val.length > 0 && val.length <= 256) {
      return `${name}:${val}`;
    }
  }
  if (deliveryId.trim().length > 0) {
    return `delivery:${deliveryId.trim()}`;
  }
  const digest = createHash("sha256")
    .update(rawBody ?? new Uint8Array())
    .digest("hex");
  return `body:${digest}`;
}

/**
 * Wrap a decrypted free-form webhook payload with `wrapUntrustedContent` so the brain
 * engine sees a randomized nonce fence and marks the resulting `BotTurn` as tainted.
 */
export function formatUntrustedWebhookPayload(input: {
  readonly routineName: string;
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyText: string;
  readonly coalescedCount?: number | undefined;
}): { readonly wrappedText: string; readonly taintSource: string } {
  const safeHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.headers)) {
    const lower = key.toLowerCase();
    // Omit authorization/signature secrets from prompt context.
    if (
      lower === "authorization" ||
      lower === "cookie" ||
      lower.includes("signature") ||
      lower.includes("secret") ||
      lower.includes("token")
    ) {
      continue;
    }
    safeHeaders[lower] = value.slice(0, 240);
  }

  const truncatedBody =
    input.bodyText.length > 16_000
      ? `${input.bodyText.slice(0, 16_000)}\n[...truncated]`
      : input.bodyText;

  const rawPayload = JSON.stringify(
    {
      method: input.method,
      path: input.path,
      headers: safeHeaders,
      body: truncatedBody,
      ...(input.coalescedCount !== undefined && input.coalescedCount > 1
        ? { coalescedDeliveries: input.coalescedCount }
        : {}),
    },
    null,
    2,
  );

  const source = `webhook:${input.routineName}`;
  const wrapped = wrapUntrustedContent(rawPayload, { source });
  return {
    wrappedText: wrapped.wrapped,
    taintSource: wrapped.source,
  };
}
