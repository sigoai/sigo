import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import type { PrewarmIntent } from "@sigo/relay/channel-client";

import type { WebAccessLease } from "../security/access-scopes.ts";
import type { WebChannelAttachment } from "./channel-worker-bridge.ts";
import type { RelayAccount, RemoteConnection } from "./remote-connection.ts";

/** Computer and account authority selected by the router. */
export type EnvironmentTarget =
  | { readonly via: "local"; readonly environmentId: string }
  | {
      readonly via: "relay";
      readonly service: URL;
      readonly environmentId: string;
      readonly account: RelayAccount;
    };

export interface EnvironmentClient {
  readonly target: EnvironmentTarget;
  /** Typed RPC over the shared Environment channel, attached on first use. */
  readonly rpc: DaemonRpcClient;
  /**
   * Calls on the channel that already is connected. They fail when there is none: they never connect
   * a computer, bring it in front or ask it for approval.
   */
  readonly connectedRpc: DaemonRpcClient;
  readonly connection: RemoteConnection | undefined;
  readonly access?: WebAccessLease | undefined;
  /** Channel for a call. It asks for approval only while `retainRoute` holds the computer in front. */
  channel(): Promise<WebChannelAttachment>;
  /** Channel for background subscriptions that may share the bounded prewarm budget without taking foreground. */
  backgroundChannel?(signal: AbortSignal): Promise<WebChannelAttachment>;
  prewarm?(intent: PrewarmIntent): void;
  /** A person has this computer in front until the returned release: only then may it ask for approval. */
  retainRoute?(): () => void;
  /** Keeps the channel for a series of calls until the returned release, without asking for approval. */
  retainCalls?(): () => void;
  /** Keeps the computer connected in the background for its Inbox until the returned release. */
  retainInbox?(): () => void;
  readonly topic: WebChannelAttachment["topic"];
}
