import { type IncomingMessage, createServer, type Server, type ServerResponse } from "node:http";

import type { PreviewProxyRequest, PreviewProxyResponse } from "@sigo/cloud-environments/contract";

import { jsonErrorOutcome, writeOutcome, type PreviewOutcome } from "./live-preview-http.ts";
import { proxyPreviewRequest } from "./live-preview-proxy.ts";
import {
  createPreviewSessionStore,
  type IssuedPreviewGrant,
  type IssuePreviewGrantInput,
} from "./live-preview-sessions.ts";

export type { IssuedPreviewGrant, IssuePreviewGrantInput } from "./live-preview-sessions.ts";

export { LIVE_PREVIEW_CSP } from "./live-preview-http.ts";

const MAX_TUNNELED_PREVIEW_BODY_BYTES = 4 * 1024 * 1024;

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

export function createLivePreviewBroker(options: LivePreviewBrokerOptions = {}): LivePreviewBroker {
  let isolatedServer: Server | undefined;
  let isolatedOriginUrl: string | undefined;

  const sessions = createPreviewSessionStore({
    ...(options.now !== undefined && { now: options.now }),
    ...(options.grantTtlMs !== undefined && { grantTtlMs: options.grantTtlMs }),
    ...(options.sessionTtlMs !== undefined && { sessionTtlMs: options.sessionTtlMs }),
    isolatedOrigin: () => isolatedOriginUrl,
  });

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

    const redeemed = sessions.redeem(grantToken);
    if (!redeemed) return jsonErrorOutcome(403, "preview_grant_invalid");

    return {
      status: 302,
      headers: {
        Location: redeemed.redirectTarget,
        "Set-Cookie": `sigo_preview_${redeemed.sessionId}=${redeemed.cookieSecret}; HttpOnly; SameSite=Lax; Path=/preview/app/${redeemed.sessionId}/; Max-Age=${redeemed.maxAgeSec}`,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      },
      body: Buffer.alloc(0),
    };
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
      return proxyPreviewRequest(
        {
          method: input.method,
          url,
          cookie: input.cookie,
          accept: input.accept,
          maxBodyBytes: input.maxBodyBytes,
        },
        sessions,
      );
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
    issueGrant: (input) => sessions.issueGrant(input),
    wake,
    handleMainOriginHttp,
    handleHttp,
    handleTunneledRequest,
    hasActiveSessions: () => sessions.hasActiveSessions(),
    close,
  };
}
