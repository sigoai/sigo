import {
  DESKTOP_WORKBENCH_ORIGIN,
  isAllowedWebOrigin,
  MOBILE_APP_ORIGIN,
} from "@sigo/accounts/contract";
import { readEnvironmentPreviewPath } from "@sigo/cloud-environments/contract";
import { isAccountToken, RELAY_PROTOCOL_V2 } from "@sigo/relay/contract";

import { verifyAccountToken } from "./account-token.ts";
import { openDatabase, type Database } from "./database.ts";
import { RELAY_ACCOUNT_HEADER, type EnvironmentRelay } from "./environment-relay.ts";
import { handleEnvironmentPreviewProxy } from "./preview-proxy.ts";
import { matchRoute, type Route } from "./routes.ts";

export { EnvironmentRelay } from "./environment-relay.ts";
export { createRelayControl } from "./relay-control.ts";
export { isRelayPath } from "./routes.ts";

/** Bindings of the Relay role (ADR-0040), shared by `sigo-relay` and the self-host Worker. */
export interface RelayEnv {
  DB: D1Database;
  ENVIRONMENT_RELAY: DurableObjectNamespace<EnvironmentRelay>;
  /** The only browser origin (besides local dev origins and the native clients) allowed to open a client socket. */
  SIGO_WEB_ORIGIN?: string;
  /** API origin: issuer and audience of the Account JWTs that browsers present. */
  SIGO_SERVICE_ORIGIN?: string;
  SIGO_RELEASE_SHA?: string;
  SIGO_RELEASE?: string;
}

function webSocketProtocols(request: Request, protocol: string) {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return;
  const protocols = request.headers
    .get("Sec-WebSocket-Protocol")
    ?.split(",")
    .map((value) => value.trim());
  if (protocols?.[0] !== protocol) return;
  return protocols;
}

async function admitBrowser(
  request: Request,
  route: Route,
  protocols: string[],
  env: RelayEnv,
  db: Database,
  ctx: ExecutionContext,
): Promise<Response> {
  // Browsers are limited to the hosted Web origin (and loopback dev origins); the mobile app uses its own scheme origin and the Rust Host daemon peer pool / Desktop client presents DESKTOP_WORKBENCH_ORIGIN (web pages cannot forge either Origin).
  const origin = request.headers.get("Origin");
  if (
    !isAllowedWebOrigin(env.SIGO_WEB_ORIGIN, origin) &&
    origin !== MOBILE_APP_ORIGIN &&
    origin !== DESKTOP_WORKBENCH_ORIGIN
  )
    return new Response(null, { status: 403 });
  if (protocols.length !== 2) return new Response(null, { status: 426 });
  const credential = protocols[1];
  if (!isAccountToken(credential) || !env.SIGO_SERVICE_ORIGIN)
    return new Response(null, { status: 401 });
  const account = await verifyAccountToken(db, env.SIGO_SERVICE_ORIGIN, credential, ctx);
  if (!account) return new Response(null, { status: 401 });
  const headers = new Headers(request.headers);
  headers.set(RELAY_ACCOUNT_HEADER, account);
  return env.ENVIRONMENT_RELAY.getByName(route.id).fetch(
    new Request(request, { headers, signal: request.signal }),
  );
}

async function route(request: Request, env: RelayEnv, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/version") {
    return Response.json(
      {
        service: "sigo-relay",
        sha: env.SIGO_RELEASE_SHA || "dev",
        release: env.SIGO_RELEASE || "dev",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  const db = openDatabase(env.DB);
  const previewRoute = readEnvironmentPreviewPath(url.pathname);
  if (previewRoute) {
    return handleEnvironmentPreviewProxy(request, url, previewRoute, env.ENVIRONMENT_RELAY, db);
  }

  // Relay serves no Account or API route (ADR-0040); clients reach those on the API origin.
  const environmentRoute = matchRoute(url);
  if (!environmentRoute) return new Response(null, { status: 404 });
  const protocols = webSocketProtocols(request, RELAY_PROTOCOL_V2);
  if (!protocols) return new Response(null, { status: 426 });
  if (environmentRoute.role === "client") {
    return admitBrowser(request, environmentRoute, protocols, env, db, ctx);
  }
  if (protocols.length !== 1) return new Response(null, { status: 426 });
  return env.ENVIRONMENT_RELAY.getByName(environmentRoute.id).fetch(request);
}

/**
 * Cross-origin isolated hosted Web pages (COEP require-corp, ADR-0028) block cross-origin no-cors resources lacking CORP.
 * Anything returned by the Relay may be referenced directly by the page, so tag all responses with `Cross-Origin-Resource-Policy: cross-origin`; WebSocket upgrades (101) are returned as-is.
 */
function withResourcePolicy(response: Response): Response {
  if (response.status === 101 || response.webSocket) return response;
  const headers = new Headers(response.headers);
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Public Relay entry (ADR-0040): Environment WebSockets and Live Preview; every other path is 404. */
export async function handleRelayRequest(
  request: Request,
  env: RelayEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  return withResourcePolicy(await route(request, env, ctx));
}
