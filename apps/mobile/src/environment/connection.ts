import type { AccessSessionLease, DeviceSigner, EnvironmentReply } from "@sigo/access/client";

import type { MobileAccessLease } from "../security/access-scopes.ts";

// Mobile-to-environment connection: opens a computer under the account through the Relay (E2E encrypted tunnel).
// Upper-layer environment APIs (proofs, terminal data channel) only depend on this interface, regardless of transport.
// Reply, error, and signing key shapes are shared with the desktop main process (@sigo/access/client).

export {
  EnvironmentError,
  expectOk,
  readJson,
  type DeviceSigner,
  type EnvironmentPost,
  type EnvironmentReply,
} from "@sigo/access/client";

/** Inbox write lost its initiating connection before sending and is guaranteed not to have been delivered. */
export class InboxConnectionChanged extends Error {}

/** Streaming channels a device opens on the computer's Host daemon with an `observe` proof. */
export type StreamChannel = "terminal" | "conversations" | "files";

/** Terminal data channel tunnel (ADR-0028): downstream record bytes are not aligned to record boundaries; upstream sends one or more complete records per message. */
export interface RecordsTunnel {
  head: { status: number };
  body: AsyncIterable<Uint8Array>;
  send(message: Uint8Array): Promise<void>;
  close(): void;
}

/**
 * Request on a single AccessSession: environment challenges bind to the session at issuance,
 * so fetching a challenge and presenting a proof must share the same lease, unaffected if
 * the active session reconnects elsewhere in the meantime.
 */
export interface SessionLease extends AccessSessionLease {
  post: EnvironmentConnection["post"];
  openRecords?: EnvironmentConnection["openRecords"];
}

export interface EnvironmentConnection {
  /** Connection identity used to scope projection and query state to a Service and Environment. */
  readonly id: string;
  readonly access?: MobileAccessLease | undefined;
  post: (
    path: string,
    body: object,
    signal: AbortSignal,
    beforeSend?: () => void,
  ) => Promise<EnvironmentReply>;
  /**
   * Open a streaming channel, the terminal data channel unless `channel` names another: `proof` is the JSON
   * possession proof for the `observe` purpose. The Chat channel delivers one whole message per chunk.
   */
  openRecords?: (
    proof: string,
    signal: AbortSignal,
    channel?: StreamChannel,
  ) => Promise<RecordsTunnel>;
  /** This device's signing key for this environment. */
  device(): Promise<DeviceSigner | undefined>;
  /** Lease the current session: proof-bearing requests (fetch challenge + present proof) run entirely under this lease. */
  lease(): SessionLease;
  /**
   * Establish an AccessSession: a Trusted device connects with its own key; a new device first asks the account service to sign a grant.
   * Concurrent join calls coalesce into one; `stale` is the lease used by the rejected request, so if the connection has since switched
   * sessions it skips re-joining and returns immediately.
   * Throws EnvironmentError(401) or AccessRefused if joining fails.
   */
  join(signal: AbortSignal, stale?: SessionLease): Promise<void>;
}
