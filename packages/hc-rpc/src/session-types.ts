// Public and internal types for the framed core RPC session.
import type { CoreSessionError, CoreSessionErrorCode } from "./errors.ts";

export const DEFAULT_CONNECT_TIMEOUT_MS = 3_000;
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 3_000;
export const DEFAULT_RPC_TIMEOUT_MS = 3_000;
/** Default idle heartbeat / active probe budget (ms), matching core's 15s heartbeat interval. */
export const DEFAULT_IDLE_HEARTBEAT_MS = 15_000;
/** Default timeout (ms) for an independent active probe. */
export const DEFAULT_PROBE_TIMEOUT_MS = 2_000;
/** Default maximum in-flight concurrent RPCs on a control session to prevent unbounded buildup against slow peers. */
export const DEFAULT_MAX_IN_FLIGHT = 64;
/** Default maximum buffered events before an event listener is registered; closes the event channel safely on overflow so upstream can resync. */
export const DEFAULT_MAX_BUFFERED_EVENTS = 1_024;
export const EMPTY_BUFFER: Buffer = Buffer.alloc(0);

export interface CoreSessionCreditEvent {
  readonly channel: number;
  readonly bytes: number;
}

export type CoreSessionCreditListener = (event: CoreSessionCreditEvent) => void;

export type CoreHeartbeatTrigger = "idle" | "manual" | "wake";

export interface CoreHeartbeatEvent {
  readonly trigger: CoreHeartbeatTrigger;
  readonly generation: number;
  readonly outcome: "ok" | "failed" | "identity_changed";
  readonly durationMs: number;
  readonly code?: CoreSessionErrorCode;
}

export interface CoreSessionNotification {
  readonly method: string;
  readonly params: unknown;
  readonly generation: number;
  readonly channel?: number;
}

export type CoreEventNotification =
  | {
      readonly kind: "event";
      readonly seq: number;
      readonly type: string;
      readonly terminal: string;
      readonly data: unknown;
      readonly generation: number;
    }
  | {
      readonly kind: "missed";
      readonly seq: number;
      readonly terminals: unknown[];
      readonly generation: number;
    }
  | {
      readonly kind: "heartbeat";
      readonly generation: number;
    };

export interface CoreEventSubscribeOptions {
  /** Subscribe only to specific shared docs (when empty or omitted, subscribes to all terminal and doc events per core rules). */
  docs?: readonly string[];
  /** Timeout (ms) for the `events.subscribe` RPC itself. */
  timeoutMs?: number;
  /** Abort establishing this subscription. */
  signal?: AbortSignal;
  /** Idle timeout (ms) for the event channel; closes only the event channel without tearing down the underlying control session. */
  idleTimeoutMs?: number;
  /** Maximum events buffered before `onEvent` is registered (default 1024); closes the subscription safely on overflow to trigger upstream resync. */
  maxBufferedEvents?: number;
  /** Synchronously registered event callback (ensures the first event arriving in the same packet as the reply is not dropped). */
  onEvent?: (notification: CoreEventNotification) => void;
  /** Event channel close callback (covers server CLOSE, idle timeout, caller close, or underlying session close). */
  onClose?: (error: CoreSessionError) => void;
}

export interface CoreEventSubscription {
  readonly channel: number | null;
  readonly generation: number;
  readonly initial: {
    readonly seq: number;
    readonly terminals: unknown[];
  };
  readonly state: "open" | "closed";
  readonly closed: Promise<CoreSessionError>;
  onEvent(listener: (notification: CoreEventNotification) => void): () => void;
  onClose(listener: (error: CoreSessionError) => void): () => void;
  close(reason?: string): void;
}

export interface CoreTerminalAttachOptions {
  /** Target terminal address (`t1` or `machine/t1`). */
  readonly address: string;
  readonly cols: number;
  readonly rows: number;
  readonly observe: boolean;
  readonly resizeNotifications: boolean;
  readonly sizeControl?: boolean;
  /** Main-screen history lines requested before first paint on observe attach. */
  readonly history?: number;
  /** Per-call RPC timeout (ms) for the `terminal.attach` request itself. */
  readonly timeoutMs?: number;
  /** Abort establishing this attach RPC. */
  readonly signal?: AbortSignal;
}

export interface CoreTerminalChannelFrame {
  readonly kind: number;
  readonly data: Buffer;
}

export interface CoreTerminalChannel {
  readonly channel: number;
  readonly terminal: Record<string, unknown>;
  readonly resizeNotifications: boolean;
  readonly sizeControl: boolean;
  readonly automaticInput: boolean;
  readonly state: "open" | "closed";
  nextFrame(): Promise<CoreTerminalChannelFrame | undefined>;
  writeFrame(kind: number, payload: Buffer, options?: { checkBackpressure?: boolean }): boolean;
  close(): void;
}

export type CoreSessionNotificationListener = (notification: CoreSessionNotification) => void;
export type CoreSessionCloseListener = (error: CoreSessionError) => void;
export type CoreSessionHeartbeatListener = (event: CoreHeartbeatEvent) => void;

export interface CoreRpcSessionOptions {
  /** Abort connection and handshake. */
  signal?: AbortSignal;
  /** Connection timeout (ms), default 3000. */
  connectTimeoutMs?: number;
  /** Hello handshake timeout (ms), default 3000. */
  handshakeTimeoutMs?: number;
  /** Default per-RPC timeout (ms), default 3000. */
  defaultRpcTimeoutMs?: number;
  /** Expected permanent core ID; closes the connection and throws `CoreIdentityChangedError` on mismatch. */
  expectedCoreId?: string;
  /** Session generation, default 1; prevents stale messages and state cross-talk from older generations. */
  generation?: number;
  /** Inactivity duration (ms) before triggering an independent active probe; no timer starts if omitted. */
  idleHeartbeatMs?: number;
  /** Independent active probe timeout (ms), default 2000. */
  probeTimeoutMs?: number;
  /** Maximum concurrent in-flight RPCs on the control channel, default 64; excess calls queue for a slot and socket drain. */
  maxInFlight?: number;
  /** Require the peer to support framed mode; defaults to negotiation (uses framed if peer replies `framed: true`, else plain on the same connection). */
  requireFramed?: boolean;
  /** Server notification callback reserved for event subscriptions (`event` / `missed` / `heartbeat`). */
  onNotification?: CoreSessionNotificationListener;
  /** Callback for independent active probe outcomes (for structured heartbeat diagnostic logging). */
  onHeartbeat?: CoreSessionHeartbeatListener;
  /** Protocol-layer `CREDIT` flow-control credit callback. */
  onCredit?: CoreSessionCreditListener;
  /** Triggered when the session closes (peer disconnect, protocol error, or caller close). */
  onClose?: CoreSessionCloseListener;
}

export interface CoreRpcCallOptions {
  /** Per-call timeout (ms); timeout cleans up only this call without closing the session. */
  timeoutMs?: number;
  /** Per-call cancellation signal; cancellation cleans up only this call without closing the session. */
  signal?: AbortSignal;
  /** Whether this is a side-effecting write; if the underlying connection closes after dispatch, the error marks `outcomeUnknown: true`. */
  write?: boolean;
}

export interface PendingRpc {
  readonly id: number;
  readonly method: string;
  readonly startedAt: number;
  readonly write: boolean;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly signal: AbortSignal | undefined;
  readonly onAbort: (() => void) | undefined;
  readonly onResultSync: ((result: unknown) => void) | undefined;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

export interface QueuedRpc extends PendingRpc {
  readonly params: object;
}

export function detachPendingRpc(entry: PendingRpc): void {
  clearTimeout(entry.timer);
  if (entry.signal && entry.onAbort) {
    entry.signal.removeEventListener("abort", entry.onAbort);
  }
}

export interface ActiveEventChannel {
  channel: number | null;
  handleNotification(method: string, params: unknown): void;
  handlePayload(payload: Buffer): void;
  closeInternal(error: CoreSessionError, sendWireClose: boolean, discardBuffered?: boolean): void;
}

export interface ActiveAttachChannel {
  pushFrame(kind: number, data: Buffer): void;
  onPeerClose(): void;
  onProtocolError(error: Error): void;
  onSessionTerminated(error: CoreSessionError): void;
}
