import { EnvironmentError, type EnvironmentReply, type WaitingApproval } from "@sigo/access/client";
import type { ApprovalStatus } from "@sigo/access/contract";
import {
  EnvironmentRequestUnsent,
  isDaemonRpcError,
  StatusCode,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";
import type { ChannelTopic, TopicState } from "@sigo/relay/channel-client";
import type { TopicCursor } from "@sigo/relay/contract";
import { ProtoInboxUnauthorizedError } from "@sigo/terminals/client";

import type { MobileAccessLease } from "../security/access-scopes.ts";

export {
  EnvironmentError,
  expectOk,
  readJson,
  type DeviceSigner,
  type EnvironmentReply,
} from "@sigo/access/client";

/** An Inbox write lost its initiating connection before dispatch. */
export class InboxConnectionChanged extends EnvironmentRequestUnsent {}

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
  /** Gated client for the context clients; see `DaemonRpcSession`. */
  readonly rpc: DaemonRpcClient;
  /** Client for a write that `beforeSend` may still cancel right before its request leaves. */
  readonly guardedRpc: (beforeSend: () => void) => DaemonRpcClient;
  /** JSON request that only Bots still use (removed by SIGO-1002). */
  post(path: string, body: object, signal: AbortSignal): Promise<EnvironmentReply>;
  /** Follow a live subscription that every consumer of this connection shares. */
  topic(
    topic: ChannelTopic<unknown>,
    signal: AbortSignal,
    seed?: { cursor: TopicCursor; value: unknown },
  ): AsyncIterable<TopicState<unknown>>;
  openRecords(signal: AbortSignal, channel?: StreamChannel): Promise<RecordsTunnel>;
  join(signal: AbortSignal): Promise<void>;
  /** Explicitly allow a grant for the next admission attempt. */
  enableEnrollment?(): void;
  approvalStatus?(waiting?: WaitingApproval): ApprovalStatus | undefined;
  cancelApproval?(signal: AbortSignal, verificationCode?: string): Promise<void>;
}

/** Whether the computer answered that this device may not make the call, so nothing was applied. */
export function isAccessDenied(error: unknown): boolean {
  return (
    error instanceof ProtoInboxUnauthorizedError ||
    (error instanceof EnvironmentError && (error.status === 401 || error.status === 403)) ||
    (isDaemonRpcError(error) &&
      (error.status === StatusCode.UNAUTHENTICATED ||
        error.status === StatusCode.PERMISSION_DENIED))
  );
}

export { type WaitingApproval };
