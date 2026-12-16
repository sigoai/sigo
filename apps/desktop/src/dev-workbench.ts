import { isAbsolute } from "node:path";

import { isLoopbackOrigin } from "@sigo/accounts/contract";

import {
  CROSS_ORIGIN_ISOLATION_HEADERS,
  IMAGE_SOURCE,
  relayConnectSource,
  serviceConnectSources,
  WORKBENCH_HEADERS,
} from "./workbench-headers.ts";

// `pnpm dev:desktop` (SIGO-168): the workbench window remains `sigo-local://workbench/` (window
// identity, IPC verification, and the `/api/` refusal are unchanged); only pages and static files are
// fetched from the Vite dev server, with Vite HMR WebSocket connecting directly to Vite.
// Dev mode is enabled only via env vars from `tooling/dev`; packaged builds (`app.isPackaged`)
// always ignore it and serve from the web build output directory.

/** Vite dev server address (loopback http origin with port). */
const WEB_ORIGIN_VARIABLE = "SIGO_DEV_WEB_ORIGIN";
/** Separate Electron userData for the dev instance (keeps single-instance lock and session partition separate from daily Sigo). */
const USER_DATA_VARIABLE = "SIGO_DEV_USER_DATA";

export interface DevWorkbench {
  /** Vite dev server origin, e.g. `http://127.0.0.1:5173`. */
  webOrigin: string;
  userData: string;
}

/**
 * Reads dev mode config. Returns undefined when `SIGO_DEV_WEB_ORIGIN` is unset or when packaged
 * (production behavior). Throws if set to an invalid value (non-loopback, missing port, or
 * non-absolute userData) so a misconfigured dev entry fails loudly instead of falling back to prod.
 */
export function readDevWorkbench(
  env: NodeJS.ProcessEnv,
  packaged: boolean,
): DevWorkbench | undefined {
  const webOrigin = env[WEB_ORIGIN_VARIABLE];
  if (packaged || !webOrigin) return undefined;
  if (!isLoopbackOrigin(webOrigin) || !new URL(webOrigin).port)
    throw new Error(
      `${WEB_ORIGIN_VARIABLE} must be a loopback http origin with a port: ${webOrigin}`,
    );
  const userData = env[USER_DATA_VARIABLE];
  if (!userData || !isAbsolute(userData))
    throw new Error(`${USER_DATA_VARIABLE} must be an absolute path.`);
  return { webOrigin, userData };
}

/**
 * CSP for dev mode pages: extends production CSP to allow the HMR WebSocket for this Vite origin only
 * (plus the discovered Relay origin, as in production), and permits inline scripts (React Refresh
 * preamble, router hydration) and inline styles (CSS HMR injects `<style>`) required by Vite dev pages.
 * Used only for pages and static files from the dev server; `/api/` refusals still carry prod headers.
 */
export function devContentSecurityPolicy(webOrigin: string, relay?: URL, service?: URL): string {
  const hmr = new URL(webOrigin);
  hmr.protocol = "ws:";
  const connectSources = ["'self'", hmr.origin];
  if (relay) {
    const relaySource = relayConnectSource(relay);
    if (!connectSources.includes(relaySource)) connectSources.push(relaySource);
  }
  if (service) {
    for (const source of serviceConnectSources(service)) {
      if (!connectSources.includes(source)) connectSources.push(source);
    }
  }
  return [
    "default-src 'self'",
    IMAGE_SOURCE,
    "script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "media-src 'self' data:",
    `connect-src ${connectSources.join(" ")}`,
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "form-action 'self'",
  ].join("; ");
}

/** Request headers forwarded to Vite: only those that determine response shape (Vite uses Accept / Sec-Fetch-Dest to distinguish CSS modules from stylesheets). */
const FORWARDED_REQUEST_HEADERS = ["accept", "accept-language", "sec-fetch-dest", "sec-fetch-mode"];
/** Vite response headers stripped before passing to the renderer: hop-by-hop and length headers are re-determined by Electron, and security headers are replaced with dev CSP. */
const DROPPED_RESPONSE_HEADERS = [
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  // `fetch` already decoded the body.
  "content-encoding",
  "set-cookie",
  "content-security-policy",
  "x-content-type-options",
];

/**
 * Forwards a page or static asset protocol request (caller has verified window identity and confirmed
 * it is not `/api/`) verbatim to the Vite dev server. Targets only this origin using the pathname
 * and query string from the protocol URL; returns 502 if Vite is unreachable.
 */
export async function serveDevPage(
  request: Request,
  webOrigin: string,
  relay?: URL,
  service?: URL,
): Promise<Response> {
  const url = new URL(request.url);
  const target = new URL(url.pathname + url.search, webOrigin);
  const headers: Record<string, string> = {};
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers[name] = value;
  }
  const policy = {
    ...WORKBENCH_HEADERS,
    ...CROSS_ORIGIN_ISOLATION_HEADERS,
    "Content-Security-Policy": devContentSecurityPolicy(webOrigin, relay, service),
  };
  let reply: Response;
  let body: ArrayBuffer | null;
  try {
    reply = await fetch(target, { headers, redirect: "manual", signal: request.signal });
    // Read the whole asset: page loads hang when Electron's protocol handler streams a `fetch` body.
    body = reply.body && (await reply.arrayBuffer());
  } catch (error: unknown) {
    if (!request.signal.aborted) console.error(error);
    return new Response(null, { status: 502, headers: policy });
  }
  const replyHeaders = new Headers(reply.headers);
  for (const name of DROPPED_RESPONSE_HEADERS) replyHeaders.delete(name);
  for (const [name, value] of Object.entries(policy)) replyHeaders.set(name, value);
  return new Response(body, {
    status: reply.status,
    statusText: reply.statusText,
    headers: replyHeaders,
  });
}
