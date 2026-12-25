import {
  environmentPreviewPath,
  type PreviewProxyResponse,
} from "@sigo/cloud-environments/contract";
import { findEnvironmentLink } from "@sigo/relay/server";

import type { Database } from "./database.ts";
import type { EnvironmentRelay } from "./environment-relay.ts";

const REDEEM_PATH = "/preview/redeem";

/** On every preview response, whoever wrote it. */
const PREVIEW_SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "sandbox allow-scripts allow-forms allow-popups allow-downloads; frame-ancestors 'none'",
};

/**
 * The headers of a proxied page that reach the browser as the host sent them. Besides these only
 * `Location` passes, with a preview path rewritten to the Relay's own. Desktop reads
 * `X-Sigo-Live-Preview` to tell a proxied page from an error of Sigo itself.
 */
const PASSED_APP_HEADERS = [
  "Content-Type",
  "Content-Language",
  "Content-Disposition",
  "X-Sigo-Live-Preview",
];

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

/** `/preview/app/<session>/...`; the session ID is 12 random bytes in hex (`live_preview.rs`). */
const APP_PATH_PATTERN = /^\/preview\/app\/([0-9a-f]{24})(?:\/|$)/;
const SESSION_COOKIE_PATTERN = /^sigo_preview_([0-9a-f]{24})=([A-Za-z0-9_-]{1,128})$/;

function decodeBase64Bytes(base64: string): Uint8Array {
  if (!base64) return new Uint8Array();
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function previewError(status: number, error: string, headers?: Record<string, string>): Response {
  return Response.json({ error }, { status, headers: { ...headers, ...PREVIEW_SECURITY_HEADERS } });
}

function invalidResponse(): Response {
  return previewError(502, "invalid_preview_response");
}

function hostHeader(proxied: PreviewProxyResponse, name: string): string | undefined {
  const wanted = name.toLowerCase();
  return Object.entries(proxied.headers).find(([key]) => key.toLowerCase() === wanted)?.[1];
}

/** The `name=value` pair of the session's cookie in a `Cookie` or `Set-Cookie` value, if it is there. */
function sessionCookie(value: string | null | undefined, sessionId: string): string | undefined {
  return value
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => SESSION_COOKIE_PATTERN.exec(part)?.[1] === sessionId);
}

/** A redeemed grant opens one preview session and does nothing else. */
function redeemResponse(proxied: PreviewProxyResponse, environmentId: string, url: URL): Response {
  if (proxied.status === 400) return previewError(400, "invalid_request");
  if (proxied.status === 403) return previewError(403, "preview_grant_invalid");
  const location = hostHeader(proxied, "location") ?? "";
  const sessionId = APP_PATH_PATTERN.exec(location)?.[1];
  if (proxied.status !== 302 || proxied.bodyBase64 !== "" || !sessionId) return invalidResponse();

  // Compare the address the browser would load: dot segments and backslashes can leave the session.
  const sessionPath = environmentPreviewPath(environmentId, `/preview/app/${sessionId}/`);
  const target = new URL(environmentPreviewPath(environmentId, location), url.origin);
  if (target.origin !== url.origin || !target.pathname.startsWith(sessionPath))
    return invalidResponse();

  const headers = new Headers(PREVIEW_SECURITY_HEADERS);
  headers.set("Location", `${target.pathname}${target.search}${target.hash}`);
  // Only the leading pair names the cookie; everything after it is an attribute the host chose.
  const cookie = sessionCookie(hostHeader(proxied, "set-cookie")?.split(";")[0], sessionId);
  if (cookie) {
    const secure = url.protocol === "https:" ? "; Secure" : "";
    headers.set("Set-Cookie", `${cookie}; HttpOnly; SameSite=Lax; Path=${sessionPath}${secure}`);
  }
  return new Response(null, { status: 302, headers });
}

function appResponse(
  proxied: PreviewProxyResponse,
  environmentId: string,
  method: string,
): Response {
  // 1xx is not a final answer, and `Response` cannot carry it.
  if (proxied.status < 200) return invalidResponse();
  const headers = new Headers();
  for (const name of PASSED_APP_HEADERS) {
    const value = hostHeader(proxied, name);
    if (value !== undefined) headers.set(name, value);
  }
  const location = hostHeader(proxied, "location");
  if (location !== undefined) {
    headers.set(
      "Location",
      location.startsWith("/preview/") ? environmentPreviewPath(environmentId, location) : location,
    );
  }
  for (const [name, value] of Object.entries(PREVIEW_SECURITY_HEADERS)) headers.set(name, value);
  const empty = method === "HEAD" || NULL_BODY_STATUSES.has(proxied.status);
  return new Response(empty ? null : decodeBase64Bytes(proxied.bodyBase64), {
    status: proxied.status,
    headers,
  });
}

/**
 * Proxies remote Web & Mobile Live Preview requests (`/v1/environments/:id/preview/redeem` and
 * `/v1/environments/:id/preview/app/*`) over the environment's Host daemon control socket.
 *
 * Any Account can link an Environment and run its own program as the host, so the host is untrusted
 * here: it gets only its own session cookie, and it chooses only a page's content, never what the
 * browser may do with it on the Relay origin or on a sibling origin (ADR-0040).
 */
export async function handleEnvironmentPreviewProxy(
  request: Request,
  url: URL,
  previewRoute: { readonly environmentId: string; readonly previewPath: string },
  relays: DurableObjectNamespace<EnvironmentRelay>,
  db: Database,
): Promise<Response> {
  const { environmentId, previewPath } = previewRoute;
  const redeeming = previewPath === REDEEM_PATH;
  if (request.method !== "GET" && (redeeming || request.method !== "HEAD")) {
    return previewError(405, "method_not_allowed", { Allow: redeeming ? "GET" : "GET, HEAD" });
  }
  // Browsers mark the fetch of a service-worker script. A worker would outlive the preview session.
  if (request.headers.has("Service-Worker")) {
    return previewError(403, "service_worker_not_allowed");
  }
  const link = await findEnvironmentLink(db, environmentId);
  if (!link) return previewError(404, "unknown_environment");

  // On a self-hosted Service the browser also sends the Account's cookies here.
  const sessionId = APP_PATH_PATTERN.exec(previewPath)?.[1];
  const cookie = sessionId && sessionCookie(request.headers.get("Cookie"), sessionId);
  const accept = request.headers.get("Accept") ?? undefined;
  const proxied = await relays.getByName(environmentId).proxyPreview({
    method: request.method,
    path: `${previewPath}${url.search}`,
    ...(cookie && { cookie }),
    ...(accept !== undefined && { accept }),
  });
  if (!proxied) return previewError(503, "environment_offline");

  return redeeming
    ? redeemResponse(proxied, environmentId, url)
    : appResponse(proxied, environmentId, request.method);
}
