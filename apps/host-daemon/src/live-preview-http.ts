import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";

/** Security CSP applied to all proxied preview documents so preview code cannot escape into Sigo's origin. */
export const LIVE_PREVIEW_CSP: string =
  "sandbox allow-scripts allow-forms allow-popups allow-downloads; frame-ancestors 'none'";

export const STRIPPED_UPSTREAM_HEADERS: Set<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "set-cookie",
  "content-length",
  "content-encoding",
  // Never let upstream preview servers overwrite Sigo's security headers.
  "cache-control",
  "referrer-policy",
  "x-content-type-options",
  "content-security-policy",
  "content-security-policy-report-only",
  "x-frame-options",
  "x-sigo-live-preview",
  "access-control-allow-origin",
  "access-control-allow-credentials",
  "access-control-allow-headers",
  "access-control-allow-methods",
]);

export const SESSION_ID_PATTERN: RegExp = /^[a-f0-9]{24}$/;

export interface PreviewOutcome {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: Buffer;
}

export function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return undefined;
}

export function jsonErrorOutcome(
  status: number,
  error: string,
  extraHeaders: Record<string, string> = {},
): PreviewOutcome {
  return {
    status,
    headers: {
      ...extraHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    },
    body: Buffer.from(JSON.stringify({ error }), "utf8"),
  };
}

export function writeOutcome(response: ServerResponse, outcome: PreviewOutcome): void {
  response.writeHead(outcome.status, outcome.headers);
  response.end(outcome.body);
}
