import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { isLoopbackPreviewUrl } from "@sigo/bots/contract";
import type { PreviewProxyRequest, PreviewProxyResponse } from "@sigo/cloud-environments/contract";

const DEFAULT_GRANT_TTL_MS = 60_000;
const DEFAULT_SESSION_TTL_MS = 15 * 60_000;
const PROXY_TIMEOUT_MS = 15_000;
const MAX_TUNNELED_PREVIEW_BODY_BYTES = 4 * 1024 * 1024;
const SESSION_ID_PATTERN = /^[a-f0-9]{24}$/;

/** Security CSP applied to all proxied preview documents so preview code cannot escape into Sigo's origin. */
export const LIVE_PREVIEW_CSP =
  "sandbox allow-scripts allow-forms allow-popups allow-downloads; frame-ancestors 'none'";

const STRIPPED_UPSTREAM_HEADERS = new Set([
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

interface PreviewGrantRecord {
  readonly proofId: string;
  readonly botId: string;
  readonly title: string;
  readonly targetOrigin: string;
  readonly initialPath: string;
  readonly actorId: string;
  readonly expiresAt: number;
}

interface PreviewSessionRecord {
  readonly id: string;
  readonly secretDigest: Buffer;
  readonly targetOrigin: string;
  readonly expiresAt: number;
}

export interface IssuePreviewGrantInput {
  readonly proofId: string;
  readonly botId: string;
  readonly title: string;
  readonly targetUrl: string;
  readonly actorId: string;
}

export interface IssuedPreviewGrant {
  readonly grantToken: string;
  readonly redeemPath: string;
  readonly previewOrigin?: string | undefined;
  readonly expiresAt: number;
}

export interface LivePreviewBrokerOptions {
  readonly now?: () => number;
  readonly grantTtlMs?: number;
  readonly sessionTtlMs?: number;
  /** Optional wake hook for hibernated cloud/local preview environments. */
  readonly onWake?: (input: {
    readonly botId: string;
    readonly proofId: string;
  }) => Promise<boolean>;
}

interface PreviewOutcome {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: Buffer;
}

/**
 * Authenticated Live Preview broker for Host daemon (SIGO-373, Decision 0050):
 * - Runs on a dedicated ephemeral loopback origin (`127.0.0.1:<port>`) separate from Host daemon's workbench
 *   origin so preview HTML/JS can never access `/api/*` cookies or `localStorage`.
 * - Exchanges a single-use grant at `GET /preview/redeem?grant=...` for a scoped `HttpOnly` cookie.
 * - Reverse-proxies `/preview/app/<sessionId>/*` strictly to validated loopback preview targets while
 *   enforcing `CSP: sandbox`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, and `X-Content-Type-Options: nosniff`
 *   after stripping any upstream security header overrides.
 * - Also serves remote Web/Mobile requests tunneled via `apps/relay` (`handleTunneledRequest`).
 */
export interface LivePreviewBroker {
  startIsolatedServer(): Promise<string>;
  isolatedOrigin(): string | undefined;
  issueGrant(input: IssuePreviewGrantInput): IssuedPreviewGrant | undefined;
  wake(input: { readonly botId: string; readonly proofId: string }): Promise<boolean>;
  /** Handle requests arriving on Host daemon's main workbench origin (redirects `/preview/redeem` to isolated origin, blocks `/preview/app/*`). */
  handleMainOriginHttp(request: IncomingMessage, response: ServerResponse): Promise<void>;
  /** Handle requests directly on the isolated preview origin (or in unit tests without starting a listener). */
  handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void>;
  /** Handle remote Live Preview requests forwarded over the authenticated Relay control socket. */
  handleTunneledRequest(request: PreviewProxyRequest): Promise<PreviewProxyResponse>;
  /** True while any unexpired preview grant or session exists. */
  hasActiveSessions(): boolean;
  close(): void;
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function readCookie(header: string | undefined, name: string): string | undefined {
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

function jsonErrorOutcome(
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

function writeOutcome(response: ServerResponse, outcome: PreviewOutcome): void {
  response.writeHead(outcome.status, outcome.headers);
  response.end(outcome.body);
}

export function createLivePreviewBroker(options: LivePreviewBrokerOptions = {}): LivePreviewBroker {
  const clock = options.now ?? (() => Date.now());
  const grantTtlMs = options.grantTtlMs ?? DEFAULT_GRANT_TTL_MS;
  const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;

  const grants = new Map<string, PreviewGrantRecord>();
  const sessions = new Map<string, PreviewSessionRecord>();
  let isolatedServer: Server | undefined;
  let isolatedOriginUrl: string | undefined;

  function pruneExpired(now: number): void {
    for (const [key, record] of grants) {
      if (record.expiresAt <= now) grants.delete(key);
    }
    for (const [key, record] of sessions) {
      if (record.expiresAt <= now) sessions.delete(key);
    }
  }

  function issueGrant(input: IssuePreviewGrantInput): IssuedPreviewGrant | undefined {
    if (!isLoopbackPreviewUrl(input.targetUrl)) return undefined;
    const parsed = URL.parse(input.targetUrl);
    if (!parsed) return undefined;

    const now = clock();
    pruneExpired(now);

    const grantToken = randomBytes(32).toString("base64url");
    const digestKey = sha256(grantToken).toString("hex");
    const expiresAt = now + grantTtlMs;
    const initialPath = `${parsed.pathname || "/"}${parsed.search}`;

    grants.set(digestKey, {
      proofId: input.proofId,
      botId: input.botId,
      title: input.title,
      targetOrigin: parsed.origin,
      initialPath,
      actorId: input.actorId,
      expiresAt,
    });

    return {
      grantToken,
      redeemPath: `/preview/redeem?grant=${encodeURIComponent(grantToken)}`,
      ...(isolatedOriginUrl !== undefined && { previewOrigin: isolatedOriginUrl }),
      expiresAt,
    };
  }

  async function wake(input: {
    readonly botId: string;
    readonly proofId: string;
  }): Promise<boolean> {
    if (!options.onWake) return true;
    return options.onWake(input);
  }

  function processRedeem(url: URL): PreviewOutcome {
    const grantToken = url.searchParams.get("grant");
    if (!grantToken || grantToken.length < 16 || grantToken.length > 512) {
      return jsonErrorOutcome(403, "preview_grant_invalid");
    }

    const now = clock();
    pruneExpired(now);
    const digestKey = sha256(grantToken).toString("hex");
    const record = grants.get(digestKey);
    // Single-use: remove immediately before validating TTL to prevent replay races.
    grants.delete(digestKey);
    if (!record || record.expiresAt <= now) {
      return jsonErrorOutcome(403, "preview_grant_invalid");
    }

    const sessionId = randomBytes(12).toString("hex");
    const secret = randomBytes(32).toString("base64url");
    const expiresAt = now + sessionTtlMs;
    sessions.set(sessionId, {
      id: sessionId,
      secretDigest: sha256(secret),
      targetOrigin: record.targetOrigin,
      expiresAt,
    });

    const maxAgeSec = Math.max(1, Math.floor(sessionTtlMs / 1000));
    const normalizedInitial = record.initialPath.startsWith("/")
      ? record.initialPath
      : `/${record.initialPath}`;
    const redirectTarget = `/preview/app/${sessionId}${normalizedInitial}`;

    return {
      status: 302,
      headers: {
        Location: redirectTarget,
        "Set-Cookie": `sigo_preview_${sessionId}=${secret}; HttpOnly; SameSite=Lax; Path=/preview/app/${sessionId}/; Max-Age=${maxAgeSec}`,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      },
      body: Buffer.alloc(0),
    };
  }

  async function processProxy(input: {
    readonly method: string;
    readonly url: URL;
    readonly cookie: string | undefined;
    readonly accept: string | undefined;
    readonly maxBodyBytes?: number | undefined;
  }): Promise<PreviewOutcome> {
    const prefix = "/preview/app/";
    const rest = input.url.pathname.slice(prefix.length);
    const slashIdx = rest.indexOf("/");
    const sessionId = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
    const upstreamPath = slashIdx >= 0 ? rest.slice(slashIdx) : "/";

    if (!SESSION_ID_PATTERN.test(sessionId)) {
      return jsonErrorOutcome(401, "preview_auth_required");
    }

    const now = clock();
    pruneExpired(now);
    const session = sessions.get(sessionId);
    if (!session || session.expiresAt <= now) {
      sessions.delete(sessionId);
      return jsonErrorOutcome(401, "preview_auth_required");
    }

    const cookieVal = readCookie(input.cookie, `sigo_preview_${sessionId}`);
    if (!cookieVal) {
      return jsonErrorOutcome(401, "preview_auth_required");
    }
    const candidateDigest = sha256(cookieVal);
    if (
      candidateDigest.length !== session.secretDigest.length ||
      !timingSafeEqual(candidateDigest, session.secretDigest)
    ) {
      return jsonErrorOutcome(401, "preview_auth_required");
    }

    if (input.method !== "GET" && input.method !== "HEAD") {
      return jsonErrorOutcome(405, "method_not_allowed", { Allow: "GET, HEAD" });
    }

    const upstreamUrl = `${session.targetOrigin}${upstreamPath}${input.url.search}`;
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

  async function processRequest(input: {
    readonly method: string;
    readonly rawUrl: string;
    readonly cookie: string | undefined;
    readonly accept: string | undefined;
    readonly maxBodyBytes?: number | undefined;
  }): Promise<PreviewOutcome> {
    const url = new URL(input.rawUrl, "http://127.0.0.1");

    if (url.pathname === "/preview/redeem") {
      if (input.method !== "GET") {
        return jsonErrorOutcome(405, "method_not_allowed", { Allow: "GET" });
      }
      return processRedeem(url);
    }

    if (url.pathname.startsWith("/preview/app/")) {
      return processProxy({
        method: input.method,
        url,
        cookie: input.cookie,
        accept: input.accept,
        maxBodyBytes: input.maxBodyBytes,
      });
    }

    return jsonErrorOutcome(404, "not_found");
  }

  async function handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const outcome = await processRequest({
      method: request.method ?? "GET",
      rawUrl: request.url ?? "/",
      cookie: request.headers.cookie,
      accept: typeof request.headers.accept === "string" ? request.headers.accept : undefined,
    });
    writeOutcome(response, outcome);
  }

  async function handleMainOriginHttp(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    if (!isolatedOriginUrl) {
      await handleHttp(request, response);
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/preview/redeem") {
      if (request.method !== "GET") {
        writeOutcome(response, jsonErrorOutcome(405, "method_not_allowed", { Allow: "GET" }));
        return;
      }
      // Bounce to the dedicated isolated loopback origin before redeeming the grant or setting any cookie.
      writeOutcome(response, {
        status: 302,
        headers: {
          Location: `${isolatedOriginUrl}${url.pathname}${url.search}`,
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
        },
        body: Buffer.alloc(0),
      });
      return;
    }
    writeOutcome(response, jsonErrorOutcome(403, "preview_origin_isolated"));
  }

  async function handleTunneledRequest(
    request: PreviewProxyRequest,
  ): Promise<PreviewProxyResponse> {
    const outcome = await processRequest({
      method: request.method,
      rawUrl: request.path,
      cookie: request.cookie,
      accept: request.accept,
      maxBodyBytes: MAX_TUNNELED_PREVIEW_BODY_BYTES,
    });
    return {
      requestId: request.requestId,
      status: outcome.status,
      headers: outcome.headers,
      bodyBase64: outcome.body.toString("base64"),
    };
  }

  async function startIsolatedServer(): Promise<string> {
    if (isolatedOriginUrl) return isolatedOriginUrl;
    const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (req, res) => {
      const host = req.headers.host;
      const addr = server.address();
      const boundPort = addr && typeof addr !== "string" ? addr.port : 0;
      if (host !== `127.0.0.1:${boundPort}` && host !== `localhost:${boundPort}`) {
        writeOutcome(res, jsonErrorOutcome(403, "wrong_host"));
        return;
      }
      void handleHttp(req, res).catch(() => {
        if (!res.headersSent) {
          writeOutcome(res, jsonErrorOutcome(500, "internal_error"));
        }
      });
    });
    const boundPort = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        const addr = server.address();
        if (!addr || typeof addr === "string") reject(new Error("Missing preview listener port."));
        else resolve(addr.port);
      });
    });
    isolatedServer = server;
    isolatedOriginUrl = `http://127.0.0.1:${boundPort}`;
    return isolatedOriginUrl;
  }

  function close(): void {
    grants.clear();
    sessions.clear();
    if (isolatedServer) {
      isolatedServer.close();
      isolatedServer.closeAllConnections();
      isolatedServer = undefined;
    }
    isolatedOriginUrl = undefined;
  }

  return {
    startIsolatedServer,
    isolatedOrigin: () => isolatedOriginUrl,
    issueGrant,
    wake,
    handleMainOriginHttp,
    handleHttp,
    handleTunneledRequest,
    hasActiveSessions() {
      pruneExpired(clock());
      return grants.size > 0 || sessions.size > 0;
    },
    close,
  };
}
