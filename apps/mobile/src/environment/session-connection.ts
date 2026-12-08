import { accessSessionKeeper } from "@sigo/access/client";

import type {
  DeviceSigner,
  EnvironmentConnection,
  EnvironmentPost,
  EnvironmentReply,
  RecordsTunnel,
  SessionLease,
} from "./connection.ts";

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
  openRecords?(proof: string, session: string | null, signal: AbortSignal): Promise<RecordsTunnel>;
}

export interface SessionConnectionOptions {
  id: string;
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
  const keeper = accessSessionKeeper<void>({ join: (signal) => options.join(post, signal) });

  function postWith(current: () => string | null): EnvironmentConnection["post"] {
    return async (path, body, signal, beforeSend) => {
      const response = await transport.request(path, body, current(), signal, beforeSend);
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
    return (proof: string, signal: AbortSignal) =>
      transport.openRecords?.(proof, current(), signal) ??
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
    post,
    ...(openRecords && { openRecords }),
    device: () => options.device(),
    lease,
    async join(signal, stale) {
      await keeper.join(signal, stale);
    },
  };
}
