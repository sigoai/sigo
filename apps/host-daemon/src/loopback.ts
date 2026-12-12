import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Host daemon loopback listener (ADR-0014): binds only to 127.0.0.1 and serves the Local workbench page,
// local auth endpoint, workbench APIs, and Relay tunnel requests. All requests pass these Host / Origin rules before dispatching by caller.

/** Header carried by requests forwarded through the Relay tunnel: value is an in-memory random string generated on each Host daemon start, never persisted. */
export const TUNNEL_HEADER = "x-sigo-tunnel";

/** Loopback page origin: `http://127.0.0.1:<port>` or `http://localhost:<port>`. */
const loopbackOrigin = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}$/;

/** Validate extra allowed page origins (e.g. dev server): accepts loopback origins only, otherwise throws. */
export function readPageOrigins(origins: readonly string[] = []): ReadonlySet<string> {
  for (const origin of origins)
    if (!loopbackOrigin.test(origin)) throw new Error(`Page origin must be loopback: ${origin}`);
  return new Set(origins);
}

/**
 * Host / Origin rules for local requests; returns a refusal reason (caller replies 403) if violated:
 * - `Host` must be `127.0.0.1:<port>` or `localhost:<port>` (blocks DNS rebinding);
 * - Non-GET/HEAD `Origin` must be the local page (same origin as Host) or an explicitly allowed loopback page origin (dev server proxy).
 */
export function loopbackRefusal(
  request: { method: string | undefined; host: string | undefined; origin: string | undefined },
  port: number,
  pageOrigins: ReadonlySet<string>,
): "wrong_host" | "wrong_origin" | undefined {
  const { host, origin } = request;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return "wrong_host";
  const method = request.method ?? "GET";
  if (method === "GET" || method === "HEAD") return undefined;
  if (origin === `http://${host}` || (origin !== undefined && pageOrigins.has(origin)))
    return undefined;
  return "wrong_origin";
}

/** Whether the request came through this Host daemon's Relay tunnel (constant-time comparison). */
export function isTunnelRequest(header: string | string[] | undefined, key: string): boolean {
  if (typeof header !== "string") return false;
  const given = Buffer.from(header);
  const expected = Buffer.from(key);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Security headers for API replies: not a page, no content allowed. */
export const API_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};

/**
 * Cross-origin isolation (ADR-0028): local Terminal engine and renderer share a screen SharedArrayBuffer, so the page must be `crossOriginIsolated`.
 * COEP uses `require-corp`: Safari/WebKit does not recognize `credentialless` (SIGO-295); page assets are all same-origin and marked CORP same-origin.
 */
export const CROSS_ORIGIN_ISOLATION_HEADERS: Readonly<Record<string, string>> = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

/**
 * Security headers for the Local workbench page: matches hosted Web by reading `_headers` from Web assets (`apps/web/public/_headers`).
 * Hosted CSP does not restrict `connect-src`, so same-origin `/api` needs no extra allowance. Falls back to an equally strict CSP if unreadable.
 */
export function pageHeaders(assets: string): Readonly<Record<string, string>> {
  const headers: Record<string, string> = {
    ...CROSS_ORIGIN_ISOLATION_HEADERS,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy":
      "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  };
  let text: string;
  try {
    text = readFileSync(join(assets, "_headers"), "utf8");
  } catch {
    // Incomplete assets: use the defaults above; the page itself will fail on missing files.
    return headers;
  }
  let inAll = false;
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      inAll = line.trim() === "/*";
      continue;
    }
    if (!inAll) continue;
    const separator = line.indexOf(":");
    if (separator > 0) headers[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return headers;
}
