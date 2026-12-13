import { environmentPreviewPath } from "@sigo/cloud-environments/contract";
import { findEnvironmentLink } from "@sigo/relay/server";

import type { Database } from "./database.ts";
import type { EnvironmentRelay } from "./environment-relay.ts";

const PREVIEW_SANDBOX_CSP =
  "sandbox allow-scripts allow-forms allow-popups allow-downloads; frame-ancestors 'none'";

function decodeBase64Bytes(base64: string): Uint8Array {
  if (!base64) return new Uint8Array();
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function rewriteHeaders(
  headers: Record<string, string>,
  environmentId: string,
  isHttps: boolean,
): Headers {
  const outHeaders = new Headers();
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (lower === "location" && value.startsWith("/preview/")) {
      outHeaders.set("Location", environmentPreviewPath(environmentId, value));
      continue;
    }
    if (lower === "set-cookie") {
      const rewrittenPath = value.replace(
        /Path=\/preview\/app\//i,
        `Path=/v1/environments/${environmentId}/preview/app/`,
      );
      outHeaders.set(
        "Set-Cookie",
        isHttps && !/;\s*Secure\b/i.test(rewrittenPath)
          ? `${rewrittenPath}; Secure`
          : rewrittenPath,
      );
      continue;
    }
    outHeaders.set(key, value);
  }
  return outHeaders;
}

/**
 * Proxies authenticated remote Web & Mobile Live Preview requests (`/v1/environments/:id/preview/redeem`
 * and `/v1/environments/:id/preview/app/*`) over the environment's Host daemon control socket.
 * Rewrites `Location` and `Set-Cookie` paths under `/v1/environments/:id/preview/*` and enforces
 * `CSP: sandbox`. Preview content is served from the Relay origin, never the API origin that holds
 * Account endpoints (ADR-0040).
 */
export async function handleEnvironmentPreviewProxy(
  request: Request,
  url: URL,
  previewRoute: { readonly environmentId: string; readonly previewPath: string },
  relays: DurableObjectNamespace<EnvironmentRelay>,
  db: Database,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return Response.json(
      { error: "method_not_allowed" },
      { status: 405, headers: { Allow: "GET, HEAD", "Cache-Control": "no-store" } },
    );
  }
  const link = await findEnvironmentLink(db, previewRoute.environmentId);
  if (!link) {
    return Response.json(
      { error: "unknown_environment" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  const cookieHeader = request.headers.get("Cookie") ?? undefined;
  const acceptHeader = request.headers.get("Accept") ?? undefined;
  const proxied = await relays.getByName(previewRoute.environmentId).proxyPreview({
    method: request.method,
    path: `${previewRoute.previewPath}${url.search}`,
    ...(cookieHeader !== undefined && { cookie: cookieHeader }),
    ...(acceptHeader !== undefined && { accept: acceptHeader }),
  });

  if (!proxied) {
    return Response.json(
      { error: "environment_offline" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const outHeaders = rewriteHeaders(
    proxied.headers,
    previewRoute.environmentId,
    url.protocol === "https:",
  );
  // Always enforce Relay-side security headers after copying proxied headers.
  outHeaders.set("Cache-Control", "no-store");
  outHeaders.set("Referrer-Policy", "no-referrer");
  outHeaders.set("X-Content-Type-Options", "nosniff");
  if (previewRoute.previewPath.startsWith("/preview/app/")) {
    outHeaders.set("Content-Security-Policy", PREVIEW_SANDBOX_CSP);
  }

  const body = request.method === "HEAD" ? null : decodeBase64Bytes(proxied.bodyBase64);
  return new Response(body, {
    status: proxied.status,
    headers: outHeaders,
  });
}
