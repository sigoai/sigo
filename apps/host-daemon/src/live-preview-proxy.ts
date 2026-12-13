import {
  jsonErrorOutcome,
  LIVE_PREVIEW_CSP,
  STRIPPED_UPSTREAM_HEADERS,
  type PreviewOutcome,
} from "./live-preview-http.ts";
import type { PreviewSessionStore } from "./live-preview-sessions.ts";

const PROXY_TIMEOUT_MS = 15_000;
const PROXY_PATH_PREFIX = "/preview/app/";

export interface PreviewProxyInput {
  readonly method: string;
  readonly url: URL;
  readonly cookie: string | undefined;
  readonly accept: string | undefined;
  readonly maxBodyBytes?: number | undefined;
}

/** Reverse-proxy one authenticated `/preview/app/<sessionId>/*` request to its loopback target. */
export async function proxyPreviewRequest(
  input: PreviewProxyInput,
  sessions: PreviewSessionStore,
): Promise<PreviewOutcome> {
  const rest = input.url.pathname.slice(PROXY_PATH_PREFIX.length);
  const slashIdx = rest.indexOf("/");
  const sessionId = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
  const upstreamPath = slashIdx >= 0 ? rest.slice(slashIdx) : "/";

  const targetOrigin = sessions.authorize(sessionId, input.cookie);
  if (targetOrigin === undefined) return jsonErrorOutcome(401, "preview_auth_required");
  if (input.method !== "GET" && input.method !== "HEAD") {
    return jsonErrorOutcome(405, "method_not_allowed", { Allow: "GET, HEAD" });
  }

  const upstreamUrl = `${targetOrigin}${upstreamPath}${input.url.search}`;
  try {
    const upstream = await fetch(upstreamUrl, {
      method: input.method,
      redirect: "manual",
      signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
      headers: {
        ...(typeof input.accept === "string" && { accept: input.accept }),
      },
    });
    const headers: Record<string, string> = {};
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (STRIPPED_UPSTREAM_HEADERS.has(lower)) return;
      headers[key] = value;
    });
    // Always enforce security headers AFTER copying upstream headers so upstream can never overwrite them.
    headers["Cache-Control"] = "no-store";
    headers["Referrer-Policy"] = "no-referrer";
    headers["X-Content-Type-Options"] = "nosniff";
    headers["Content-Security-Policy"] = LIVE_PREVIEW_CSP;
    headers["X-Sigo-Live-Preview"] = "authenticated";

    if (input.method === "HEAD") {
      return { status: upstream.status, headers, body: Buffer.alloc(0) };
    }
    const body = Buffer.from(await upstream.arrayBuffer());
    if (input.maxBodyBytes !== undefined && body.byteLength > input.maxBodyBytes) {
      return jsonErrorOutcome(502, "preview_payload_too_large");
    }
    return { status: upstream.status, headers, body };
  } catch {
    return jsonErrorOutcome(502, "preview_upstream_unreachable");
  }
}
