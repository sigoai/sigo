import type { EnvironmentReply, WaitingApproval } from "@sigo/access/client";
import type { ApprovalStatus } from "@sigo/access/contract";
import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import type { TopicCursor, TopicState } from "@sigo/relay/contract";

import type { MobileAccessLease } from "../security/access-scopes.ts";

export {
  EnvironmentError,
  expectOk,
  readJson,
  type DeviceSigner,
  type EnvironmentReply,
} from "@sigo/access/client";

/** An Inbox write lost its initiating connection before dispatch. */
export class InboxConnectionChanged extends Error {}

export type StreamChannel = "terminal" | "conversations" | "files";

/** A multiplexed stream carrying terminal records, conversation messages, or file messages. */
export interface RecordsTunnel {
  head: { status: number };
  body: AsyncIterable<Uint8Array>;
  send(message: Uint8Array): Promise<void>;
  close(): void;
}

export interface EnvironmentConnection {
  readonly id: string;
  readonly access?: MobileAccessLease | undefined;
  post(
    path: string,
    body: object,
    signal: AbortSignal,
    beforeSend?: () => void,
  ): Promise<EnvironmentReply>;
  topic?(
    path: string,
    parameters: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    seed?: { cursor: TopicCursor; value: unknown },
  ): AsyncIterable<TopicState<unknown>>;
  openRecords?(signal: AbortSignal, channel?: StreamChannel): Promise<RecordsTunnel>;
  join(signal: AbortSignal): Promise<void>;
  /** Explicitly allow a grant for the next admission attempt. */
  enableEnrollment?(): void;
  approvalStatus?(waiting?: WaitingApproval): ApprovalStatus | undefined;
  cancelApproval?(signal: AbortSignal, verificationCode?: string): Promise<void>;
}

/** A connection whose context clients call typed RPCs over the Secure channel. */
export interface RpcEnvironmentConnection extends EnvironmentConnection {
  readonly rpc: DaemonRpcClient;
}

export { type WaitingApproval };
