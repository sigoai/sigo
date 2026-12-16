import { relaySocketUrl } from "@sigo/relay/contract";

/**
 * Image sources for every workbench policy, packaged and dev: `blob:` because the Chat composer previews pasted images
 * and the file peek shows image files from object URLs.
 */
export const IMAGE_SOURCE = "img-src 'self' blob: data:";

const BASE_POLICY = `default-src 'self'; ${IMAGE_SOURCE}; script-src 'self' 'wasm-unsafe-eval' 'sha256-/Q9kq/ZjEkRGqo/eFts/+G0Cjcj0U4DYOAngV7hIqaE=' 'sha256-GZaDvQqe7HN8xDq72RijckVKlF3u0b+7aKQO+6k/F6w=' 'sha256-r8ZpELWxYY/C9VyWCH0y3fEU40DHx5vtDvGvUSn7S3w='; font-src 'self' data:; media-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; frame-src 'none'; form-action 'self'`;

/**
 * Security headers included on every desktop workbench protocol (`sigo-local://workbench/`) response:
 * pages, static files, denials, and local API responses. Matches what the local private listener
 * previously served (ADR-0011).
 */
export const WORKBENCH_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": BASE_POLICY,
};

/**
 * Cross-origin isolation (ADR-0028): the terminal screen is shared via SharedArrayBuffer between
 * the parser worker and renderer, so the page must be crossOriginIsolated. Same values as the
 * Host daemon loopback page and hosted Web (unified require-corp, SIGO-295); CSP only allows
 * same-origin resources, so require-corp does not block any existing loads.
 */
export const CROSS_ORIGIN_ISOLATION_HEADERS: Readonly<Record<string, string>> = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

/**
 * Loopback WebSocket source for the data channel (SIGO-289): when Host daemon is not managed by
 * Desktop (started from CLI or in dev mode), the page's data channel worker connects directly
 * to its local listener `ws://127.0.0.1:<port>/api/terminal/records`. The port changes when
 * Host daemon restarts, so allow by host; the main process injects the Local owner cookie during
 * the handshake so the page never sees it (see `terminal-records.ts`).
 */
export const RECORDS_CONNECT_SOURCE = "ws://127.0.0.1:*";

/**
 * Security headers for workbench pages and static files (including worker scripts): cross-origin
 * isolated; `connect-src` allows the loopback WebSocket for the data channel, the discovered Relay
 * WebSocket source (`wss://` or `ws://` for local dev, SIGO-167), and when an Account Service origin
 * (`SIGO_SERVICE_ORIGIN` / custom self-host origin) is active, both its HTTP and WebSocket origins
 * so the renderer can connect to `WorkspaceStore` sync WS, `CollabRoom` WS, attachments, revisions,
 * and Task identifier resolution endpoints (ADR-0059, ADR-0060).
 */
export function workbenchHeaders(
  relay: URL | undefined,
  service?: URL,
): Readonly<Record<string, string>> {
  const sources = ["'self'", RECORDS_CONNECT_SOURCE];
  if (relay) {
    const relaySource = relayConnectSource(relay);
    if (!sources.includes(relaySource)) sources.push(relaySource);
  }
  if (service) {
    for (const source of serviceConnectSources(service)) {
      if (!sources.includes(source)) sources.push(source);
    }
  }
  return {
    ...WORKBENCH_HEADERS,
    ...CROSS_ORIGIN_ISOLATION_HEADERS,
    "Content-Security-Policy": `${BASE_POLICY}; connect-src ${sources.join(" ")};`,
  };
}

/** WebSocket source for a Relay origin (`wss://<host>`, or `ws://` for local dev), used in `connect-src`. */
export function relayConnectSource(relay: URL): string {
  const socket = relaySocketUrl(relay, "/");
  return `${socket.protocol}//${socket.host}`;
}

/** HTTP and WebSocket connect sources for the active Account Service origin (`https://` + `wss://` or `http://` + `ws://`). */
export function serviceConnectSources(service: URL): readonly [string, string] {
  const wsProtocol = service.protocol === "https:" ? "wss:" : "ws:";
  return [service.origin, `${wsProtocol}//${service.host}`];
}
