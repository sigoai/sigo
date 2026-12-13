import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";

import { HostDaemonUnavailable, type OwnerSession } from "./host-daemon-client.ts";
import { WORKBENCH_HEADERS } from "./workbench-headers.ts";

// Forwarding for `/api/...` in the desktop workbench protocol (ADR-0011, ADR-0014): the main
// process holds no Environment state; local API requests are forwarded verbatim to this computer's
// sole Environment service, Host daemon (over loopback, as Local owner), without rewriting paths so
// the page uses same-origin `/api` just like a local browser. Other Environments under the Account
// are opened by the renderer via Web's Relay client (SIGO-167); the main process opens no Relay
// connections. Electron-free: the caller (protocol handler) verifies window identity first, and
// workbench API contract tests drive the "desktop protocol" transport through the same entry point.

// Terminal bytes do not pass through the main process (ADR-0028, SIGO-289): frames and input flow
// only over the data channel (MessagePort directly to the worker when managed, otherwise loopback
// WebSocket); this protocol only forwards regular workbench requests.

/** Read cap for request bodies: the real limit (4096 bytes) is enforced by Host daemon with 413; this only prevents the renderer from exhausting main process memory. */
const MAX_FORWARDED_BODY_BYTES = 64 * 1024;

/** The single workbench window served by this protocol: closing aborts `lifetime`, terminating in-flight forwards and streams. */
export interface WorkbenchWindow {
  lifetime: AbortController;
  /** Local owner session for this window (independent takeover scope). */
  hostDaemon: OwnerSession;
}

/** Protocol denial response: empty body with the same security headers as pages. */
export function refuse(status: number): Response {
  return new Response(null, { status, headers: WORKBENCH_HEADERS });
}

/**
 * Attach uniform protocol security headers to forwarded responses. Cookies set by Host daemon are
 * stripped (the Local owner cookie stays in the main process). The response stream is returned as-is:
 * when the renderer cancels, Electron cancels the stream and the loopback connection closes.
 */
function protect(response: Response) {
  const headers = new Headers(response.headers);
  headers.delete("set-cookie");
  for (const [name, value] of Object.entries(WORKBENCH_HEADERS)) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function readBody(request: Request) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_FORWARDED_BODY_BYTES) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * Forwards an `/api/...` protocol request (caller has verified window identity and confirmed the
 * path falls under `/api/`) verbatim to the local Host daemon. Method, body limit, and unknown routes
 * are decided by Host daemon, matching responses seen by a local browser or Relay.
 */
export async function serveWorkbenchApi(
  request: Request,
  window: WorkbenchWindow,
): Promise<Response> {
  const url = new URL(request.url);
  // Only literal `/api/<endpoint>` paths are accepted; `/api` itself, encoded first segments
  // (`/%61pi/`), or different casing are rejected as unknown endpoints rather than forwarded to
  // Host daemon (which treats non-`/api/` paths as pages).
  if (!url.pathname.startsWith("/api/")) return refuse(404);
  // Local auth endpoints are for browsers only: the desktop window proves identity via the process boundary, and the main process exchanges the cookie.
  if (url.pathname.startsWith("/api/local/")) return refuse(404);

  const body = await readBody(request);
  if (body === undefined) return refuse(413);
  // Abort forwarding if the renderer cancels the request or the window closes. Electron 45 does not
  // abort `request.signal` and instead cancels the response stream (whether returned already or
  // later), which aborts the forward; `request.signal` stays as a Fetch-spec fallback.
  const signal = AbortSignal.any([request.signal, window.lifetime.signal]);
  try {
    return protect(
      await window.hostDaemon.fetch({
        method: request.method,
        path: url.pathname + url.search,
        contentType: request.headers.get("content-type"),
        ...(body.byteLength > 0 && { body }),
        signal,
      }),
    );
  } catch (error: unknown) {
    // Aborted because the window closed or renderer cancelled is not a failure; return 503 while Host daemon is restarting so the page treats it as disconnected and reconnects.
    if (signal.aborted || error instanceof HostDaemonUnavailable) return refuse(503);
    if (error instanceof EnvironmentUpdateRequired)
      return protect(
        Response.json(
          {
            error: "environment_update_required",
            action: error.action,
            daemonVersion: error.daemonVersion,
          },
          { status: 426 },
        ),
      );
    console.error(error);
    return refuse(500);
  }
}
