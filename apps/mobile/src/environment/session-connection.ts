import { accessSessionKeeper } from "@sigo/access/client";

import { clearMobileEnvironment } from "../security/access-scopes.ts";
import type {
  DeviceSigner,
  EnvironmentConnection,
  EnvironmentPost,
  EnvironmentReply,
  RecordsTunnel,
  SessionLease,
  StreamChannel,
} from "./connection.ts";
import { AccessRefused } from "./join.ts";

// Environment connection with AccessSession: the session is issued in the (encrypted) response header by the environment, kept only in memory, and sent on every request.
// Transport decides how bytes travel (Relay E2E encrypted tunnel, test stub); this layer manages only the session.

export interface SessionTransportResponse {
  status: number;
  /** Session returned in the response header: string updates it, null clears it, undefined leaves it unchanged. */
  session: string | null | undefined;
  body: AsyncGenerator<Uint8Array, void, undefined>;
  close(): void;
}

export interface SessionTransport {
  request(
    path: string,
    body: object,
    session: string | null,
    signal: AbortSignal,
    beforeSend?: () => void,
  ): Promise<SessionTransportResponse>;
  openRecords?(
    proof: string,
    session: string | null,
    signal: AbortSignal,
    channel?: StreamChannel,
  ): Promise<RecordsTunnel>;
}

export interface SessionConnectionOptions {
  id: string;
  access?: EnvironmentConnection["access"];
  transport: SessionTransport;
  device(): Promise<DeviceSigner | undefined>;
  /** Establish an AccessSession via this connection's post (`/api/connect` or grant redemption). */
  join(post: EnvironmentPost, signal: AbortSignal): Promise<void>;
}

/**
 * On cold start, the Inbox stream, terminal directory, and terminal data channel each discover the missing session and join (SIGO-294).
 * Lease pinning and join coalescing come from the shared `accessSessionKeeper` (@sigo/access/client, also used by Web); this adapter
 * only binds the keeper to the transport.
 */
export function sessionConnection(options: SessionConnectionOptions): EnvironmentConnection {
  const { transport } = options;
  const access = options.access;
  const keeper = accessSessionKeeper<void>({
    join: (signal) => options.join(post, signalFor(signal)),
  });
  access?.signal.addEventListener("abort", () => keeper.accept(null), { once: true });

  function signalFor(signal: AbortSignal) {
    const active = access ? AbortSignal.any([signal, access.signal]) : signal;
    active.throwIfAborted();
    return active;
  }

  function postWith(current: () => string | null): EnvironmentConnection["post"] {
    return async (path, body, signal, beforeSend) => {
      const active = signalFor(signal);
      const response = await transport.request(path, body, current(), active, beforeSend);
      if (active.aborted) {
        response.close();
        active.throwIfAborted();
      }
      keeper.accept(response.session);
      return {
        status: response.status,
        chunks: () => response.body,
        discard: async () => response.close(),
      } satisfies EnvironmentReply;
    };
  }

  function recordsWith(current: () => string | null) {
    if (!transport.openRecords) return undefined;
    return (proof: string, signal: AbortSignal, channel?: StreamChannel) =>
      transport.openRecords?.(proof, current(), signalFor(signal), channel) ??
      Promise.reject(new Error("Records tunnel is not supported."));
  }

  const post = postWith(keeper.current);

  function lease(): SessionLease {
    const { session } = keeper.lease();
    const openRecords = recordsWith(() => session);
    return {
      session,
      post: postWith(() => session),
      ...(openRecords && { openRecords }),
    };
  }

  const openRecords = recordsWith(keeper.current);
  return {
    id: options.id,
    access,
    post,
    ...(openRecords && { openRecords }),
    device: () => options.device(),
    lease,
    async join(signal, stale) {
      try {
        await keeper.join(signalFor(signal), stale);
      } catch (error) {
        if (access?.scope.environmentId && error instanceof AccessRefused)
          void clearMobileEnvironment(access, error);
        throw error;
      }
    },
  };
}
