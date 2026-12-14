import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";

import type { ApiCaller, ApiOptions } from "./api-context.ts";
import { authorizeBotRoute, type BotScopeRoute } from "./bot-route-auth.ts";
import { ChannelResponse } from "./channel-io.ts";
import { onApiClose, reject, type ApiRequest, type ApiResponse } from "./http-io.ts";
import { MAX_WORKBENCH_BODY_BYTES } from "./workbench.ts";
import { workerRequest } from "./worker-transport.ts";

/** The Runtime worker process a request should be forwarded to. */
export interface RuntimeForwardTarget {
  readonly path: string;
  readonly signal: AbortSignal;
}

export interface RuntimeForwardingPort {
  /** Supervisor shutdown signal: aborts every in-flight forward. */
  readonly shutdown: AbortSignal;
  /**
   * Resolve the active Runtime worker, starting an on-demand one when idle exit already stopped it.
   * Throws `Runtime worker is unavailable.` when no worker can be admitted.
   */
  target(signal?: AbortSignal): Promise<RuntimeForwardTarget>;
  /** Upgrade cutover gate, resolved when the new generation accepts admissions. */
  cutover(): Promise<void> | undefined;
  /** Count an admitted request so the supervisor cancels idle exit while it runs. */
  requestStarted(): void;
  /** Release an admitted request and reschedule idle/wake timers. */
  requestFinished(): void;
  log(message: string): void;
}

export interface RuntimeForwarding {
  forward(
    path: string,
    response: ApiResponse,
    body: unknown,
    authorization?: { readonly signal: AbortSignal; readonly active: () => boolean },
  ): Promise<void>;
  serveRoute(
    request: ApiRequest,
    response: ApiResponse,
    route: BotScopeRoute,
    caller: ApiCaller,
    api: Pick<ApiOptions, "access" | "origin" | "watchCore">,
  ): Promise<void>;
}

/** Authenticated HTTP forwarding from the workbench origin into the active Runtime worker. */
export function createRuntimeForwarding(port: RuntimeForwardingPort): RuntimeForwarding {
  async function forward(
    path: string,
    response: ApiResponse,
    body: unknown,
    authorization?: { readonly signal: AbortSignal; readonly active: () => boolean },
  ) {
    const closed = new AbortController();
    const abort = () => closed.abort();
    const unwatchResponse = onApiClose(response, abort);
    if (response.destroyed) abort();
    const signal = AbortSignal.any([
      closed.signal,
      port.shutdown,
      ...(authorization ? [authorization.signal] : []),
    ]);
    port.requestStarted();
    try {
      const cutover = port.cutover();
      if (authorization && cutover) {
        // Wait only before first dispatch. The Access watch and the final check fence any request
        // whose session is revoked while the old Runtime releases its writer.
        await Promise.race([cutover, delay(1500, undefined, { signal, ref: false })]);
      }
      signal.throwIfAborted();
      if (authorization && !authorization.active())
        return reject(response, 401, "session_required");
      const current = await port.target(signal);
      signal.throwIfAborted();
      if (authorization && !authorization.active())
        return reject(response, 401, "session_required");
      const upstream = await workerRequest(current.path, path, {
        body,
        signal: AbortSignal.any([signal, current.signal]),
      }).response;
      response.writeHead(upstream.statusCode ?? 502, upstream.headers);
      if (response instanceof ChannelResponse) {
        for await (const chunk of upstream) await response.writeChunk(chunk);
        response.end();
        await response.finished();
      } else await pipeline(upstream, response);
    } catch {
      // Upstream disconnect, abort, or Runtime unavailability maps to 503 before headers are sent.
      if (!response.headersSent && !response.destroyed)
        reject(response, 503, "runtime_unavailable");
      else response.destroy();
    } finally {
      unwatchResponse();
      port.requestFinished();
    }
  }

  return {
    forward,
    async serveRoute(request, response, route, caller, api) {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        return reject(response, 405, "method_not_allowed");
      }
      if (
        Number(request.headers["content-length"]) > (route.maxBodyBytes ?? MAX_WORKBENCH_BODY_BYTES)
      ) {
        request.resume();
        return reject(response, 413, "payload_too_large");
      }
      const authorized = await authorizeBotRoute(
        request,
        response,
        api,
        caller,
        route.maxBodyBytes,
      );
      if (!authorized) return;
      const { access, body } = authorized;
      const lifetime = new AbortController();
      const unwatch = access.watch(lifetime);
      if (!access.active()) lifetime.abort();
      try {
        await forward(
          request.url ?? "/",
          response,
          { actorId: access.actorId, actorLabel: access.actorLabel, body },
          { signal: lifetime.signal, active: () => access.active() },
        );
      } finally {
        unwatch();
      }
    },
  };
}
