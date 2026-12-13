import { ENVIRONMENT_STREAM_PATH } from "@sigo/environment/contract";
import { markPhase, requestThroughRelay } from "@sigo/relay/client";
import type { TunnelRequest } from "@sigo/relay/contract";

import { pageOrigin } from "../account/page-location.ts";
import type { RemoteConnection, RemoteEnvironment } from "./remote-connection.ts";
import { secureInboxEnabled } from "./secure-inbox-rollout.ts";

/** Which AccessSession a fetch sends, and where session headers from responses go. */
export interface RelayFetchSession {
  /** Session sent with each request: the current one, or the session pinned by a lease. */
  read(): string | null;
  accept(session: string | null | undefined): void;
}

/**
 * Remote environment fetch: opens an end-to-end encrypted tunnel via Relay for each `/api/*` request (@sigo/relay/client).
 * AccessSession is returned in the encrypted response header and stored in this tab without passing through Relay in plaintext.
 */
export function createRelayFetch(
  { environmentId }: RemoteEnvironment,
  connection: RemoteConnection,
  session: RelayFetchSession,
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (
      request.method !== "POST" ||
      url.origin !== pageOrigin() ||
      !url.pathname.startsWith("/api/") ||
      url.search
    )
      throw new Error("Missing remote environment connection.");
    const [relay, pin, credential] = await Promise.all([
      connection.relay(),
      connection.pin(),
      connection.credential(),
    ]);
    const payload: TunnelRequest = {
      path: url.pathname,
      body: await request.text(),
      session: session.read(),
    };
    const response = await requestThroughRelay(
      {
        relay,
        environmentId,
        pin,
        credential,
        openSocket: (socketUrl, protocols) => new WebSocket(socketUrl, protocols),
        ...((import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1") &&
          !secureInboxEnabled &&
          payload.path === ENVIRONMENT_STREAM_PATH && {
            onPhase: (phase) => markPhase(environmentId, phase),
          }),
      },
      payload,
      request.signal,
    );
    const { head, body } = response;
    session.accept(head.session);
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      async pull(controller) {
        try {
          const next = await body.next();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        } catch (error) {
          controller.error(error);
        }
      },
      cancel() {
        response.close();
      },
    });
    return new Response(stream, {
      status: head.status,
      headers: { "Content-Type": head.contentType, "Cache-Control": "no-store" },
    });
  };
}
