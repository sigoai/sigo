import { createConnection, type Socket } from "node:net";

import {
  CoreIdentityChangedError,
  CoreRpcError,
  CoreSessionError,
  type CoreSessionErrorCode,
  type CoreSessionErrorStage,
  CoreProtocolError,
} from "./errors.ts";
import {
  encodeFrame,
  encodeJsonRpcRequest,
  FRAME_KIND,
  HEADER_BYTES,
  JsonLines,
  MAX_MESSAGE_BYTES,
  parseHandshakeResult,
  parseJsonRpcMessage,
} from "./framing.ts";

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
/** Paced credit replenishment interval (ms) for active/presize channels discarding duplicate screen output. */
const ACTIVE_DISCARD_CREDIT_MS = 32;
const EMPTY_BUFFER: Buffer = Buffer.alloc(0);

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
  readonly automaticInput: boolean;
  readonly state: "open" | "closed";
  nextFrame(): Promise<CoreTerminalChannelFrame | undefined>;
  writeFrame(kind: number, payload: Buffer, options?: { checkBackpressure?: boolean }): boolean;
  /** Enables zero-copy discard of subsequent incoming `DATA` frames with paced `CREDIT` replenishment (used by `openActiveCore` after attach). */
  setDiscardData(discard: boolean): void;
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

interface PendingRpc {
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

interface QueuedRpc extends PendingRpc {
  readonly params: object;
}

function detachPendingRpc(entry: PendingRpc): void {
  clearTimeout(entry.timer);
  if (entry.signal && entry.onAbort) {
    entry.signal.removeEventListener("abort", entry.onAbort);
  }
}

interface ActiveEventChannel {
  channel: number | null;
  handleNotification(method: string, params: unknown): void;
  handlePayload(payload: Buffer): void;
  closeInternal(error: CoreSessionError, sendWireClose: boolean, discardBuffered?: boolean): void;
}

interface ActiveAttachChannel {
  readonly discardData: boolean;
  pushFrame(kind: number, data: Buffer): void;
  noteDiscardedData(byteLength: number): void;
  onPeerClose(): void;
  onProtocolError(error: Error): void;
  onSessionTerminated(error: CoreSessionError): void;
}

/**
 * Long-lived framed RPC session: multiplexes concurrent RPCs and server notifications over `channel 0` on a single Unix socket.
 * - Each `call` has an independent timeout and cancellation scope; timeouts or cancellations clean up only that call without destroying the session.
 * - Late replies or replies with unknown `id`s are safely discarded without affecting other requests.
 * - Underlying socket closure or protocol corruption terminates the session and rejects all in-flight requests.
 */
export class CoreRpcSession {
  readonly path: string;
  readonly coreId: string;
  readonly coreName: string | null;
  readonly framed: boolean;
  readonly generation: number;
  readonly closed: Promise<CoreSessionError>;

  readonly #socket: Socket;
  readonly #defaultRpcTimeoutMs: number;
  readonly #idleHeartbeatMs: number | undefined;
  readonly #probeTimeoutMs: number;
  readonly #maxInFlight: number;
  readonly #pending = new Map<number, PendingRpc>();
  readonly #writeQueue: QueuedRpc[] = [];
  readonly #eventChannels = new Map<number, ActiveEventChannel>();
  readonly #attachChannels = new Map<number, ActiveAttachChannel>();
  /** Dispatched RPC IDs (`events.subscribe` / `terminal.attach`) cancelled or timed out before reply: retire their allocated channel on late reply. */
  readonly #abortedChannelRpcs = new Set<number>();
  /** Framed channels where this side has sent CLOSE and is awaiting the echo: discard in-flight frames meanwhile and retire the channel ID once echoed. */
  readonly #closingChannels = new Set<number>();
  readonly #notificationListeners = new Set<CoreSessionNotificationListener>();
  readonly #heartbeatListeners = new Set<CoreSessionHeartbeatListener>();
  readonly #creditListeners = new Set<CoreSessionCreditListener>();
  readonly #closeListeners = new Set<CoreSessionCloseListener>();

  #state: "open" | "closed" = "open";
  #nextId = 2;
  #buffer: Buffer;
  #lastActivityAt: number;
  #paused = false;
  #waitingDrain = false;
  #idleTimer: ReturnType<typeof setTimeout> | undefined;
  #probing:
    | {
        controller: AbortController;
        result: Promise<{ coreId: string; coreName: string | null }>;
      }
    | undefined;
  #resolveClosed!: (error: CoreSessionError) => void;

  private constructor(init: {
    path: string;
    socket: Socket;
    coreId: string;
    coreName: string | null;
    framed: boolean;
    generation: number;
    remainder: Buffer;
    defaultRpcTimeoutMs: number;
    idleHeartbeatMs?: number;
    probeTimeoutMs: number;
    maxInFlight: number;
    onNotification?: CoreSessionNotificationListener;
    onHeartbeat?: CoreSessionHeartbeatListener;
    onCredit?: CoreSessionCreditListener;
    onClose?: CoreSessionCloseListener;
  }) {
    this.path = init.path;
    this.#socket = init.socket;
    this.coreId = init.coreId;
    this.coreName = init.coreName;
    this.framed = init.framed;
    this.generation = init.generation;
    this.#buffer = init.remainder;
    this.#defaultRpcTimeoutMs = init.defaultRpcTimeoutMs;
    this.#idleHeartbeatMs = init.idleHeartbeatMs;
    this.#probeTimeoutMs = init.probeTimeoutMs;
    this.#maxInFlight = init.maxInFlight;
    this.#lastActivityAt = Date.now();
    this.closed = new Promise<CoreSessionError>((resolve) => {
      this.#resolveClosed = resolve;
    });
    if (init.onNotification) this.#notificationListeners.add(init.onNotification);
    if (init.onHeartbeat) this.#heartbeatListeners.add(init.onHeartbeat);
    if (init.onCredit) this.#creditListeners.add(init.onCredit);
    if (init.onClose) this.#closeListeners.add(init.onClose);

    this.#socket.on("data", this.#onData);
    this.#socket.once("error", this.#onSocketError);
    this.#socket.once("close", this.#onSocketClose);

    if (this.#buffer.length > 0) {
      this.#drainBuffer();
    }
    this.#scheduleIdleProbe();
  }

  get state(): "open" | "closed" {
    return this.#state;
  }

  get paused(): boolean {
    return this.#paused;
  }

  get pendingCount(): number {
    return this.#pending.size;
  }

  get queuedCount(): number {
    return this.#writeQueue.length;
  }

  get lastActivityAt(): number {
    return this.#lastActivityAt;
  }

  /** Connects a long-lived session: connects socket, runs hello handshake, and verifies identity in stages, returning a typed error on any failure. */
  static async connect(path: string, options: CoreRpcSessionOptions = {}): Promise<CoreRpcSession> {
    const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    const defaultRpcTimeoutMs = options.defaultRpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    const maxInFlight = Math.max(1, Math.floor(options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT));
    const generation = options.generation ?? 1;

    const socket = await connectSocket(path, connectTimeoutMs, options.signal);
    try {
      const { identity, remainder } = await performHandshake(
        socket,
        handshakeTimeoutMs,
        options.requireFramed ?? false,
        options.signal,
      );
      if (options.expectedCoreId && identity.id !== options.expectedCoreId) {
        socket.destroy();
        throw new CoreIdentityChangedError({
          expectedCoreId: options.expectedCoreId,
          actualCoreId: identity.id,
        });
      }
      return new CoreRpcSession({
        path,
        socket,
        coreId: identity.id,
        coreName: identity.name,
        framed: identity.framed,
        generation,
        remainder,
        defaultRpcTimeoutMs,
        ...(options.idleHeartbeatMs !== undefined && { idleHeartbeatMs: options.idleHeartbeatMs }),
        probeTimeoutMs,
        maxInFlight,
        ...(options.onNotification && { onNotification: options.onNotification }),
        ...(options.onHeartbeat && { onHeartbeat: options.onHeartbeat }),
        ...(options.onCredit && { onCredit: options.onCredit }),
        ...(options.onClose && { onClose: options.onClose }),
      });
    } catch (error) {
      socket.destroy();
      throw error;
    }
  }

  /** Sends an RPC on `channel 0` with independent timing and cancellation. */
  call(method: string, params: object = {}, options: CoreRpcCallOptions = {}): Promise<unknown> {
    return this.#callInternal(method, params, options);
  }

  /**
   * Establishes a logical `events.subscribe` subscription on this long-lived control session:
   * - In framed mode, core returns a dedicated `channel >= 1` over which event/missed/heartbeat messages arrive.
   * - Event channel closure or idle timeout does not destroy the underlying control session; callers can resubscribe on the same session.
   */
  async subscribeEvents(options: CoreEventSubscribeOptions = {}): Promise<CoreEventSubscription> {
    const params = options.docs?.length ? { docs: [...options.docs] } : {};
    const eventListeners = new Set<(notification: CoreEventNotification) => void>();
    const closeListeners = new Set<(error: CoreSessionError) => void>();
    const buffered: CoreEventNotification[] = [];
    if (options.onEvent) eventListeners.add(options.onEvent);
    if (options.onClose) closeListeners.add(options.onClose);

    let subState: "open" | "closed" = "open";
    let closedError: CoreSessionError | undefined;
    let resolveClosed!: (error: CoreSessionError) => void;
    const closed = new Promise<CoreSessionError>((resolve) => {
      resolveClosed = resolve;
    });
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let initial: { seq: number; terminals: unknown[] } | undefined;
    let mapKey: number | undefined;

    const clearIdle = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = undefined;
      }
    };

    const armIdle = () => {
      clearIdle();
      if (subState !== "open" || !options.idleTimeoutMs || options.idleTimeoutMs <= 0) return;
      idleTimer = setTimeout(() => {
        idleTimer = undefined;
        active.closeInternal(
          new CoreSessionError("stream", "timeout", {
            method: "events.subscribe",
            message: "Core event subscription timed out waiting for events or heartbeat.",
          }),
          true,
        );
      }, options.idleTimeoutMs);
    };

    const maxBufferedEvents = Math.max(
      1,
      Math.floor(options.maxBufferedEvents ?? DEFAULT_MAX_BUFFERED_EVENTS),
    );
    const emitEvent = (notification: CoreEventNotification) => {
      if (subState !== "open") return;
      armIdle();
      if (eventListeners.size === 0) {
        if (buffered.length >= maxBufferedEvents) {
          active.closeInternal(
            new CoreSessionError("stream", "backpressure", {
              method: "events.subscribe",
              message: "Core event subscription buffer exceeded capacity.",
            }),
            true,
          );
          return;
        }
        buffered.push(notification);
        return;
      }
      for (const listener of eventListeners) listener(notification);
    };

    // The event channel is a line-delimited byte stream (multiple messages per frame, or one spanning frames); split lines and parse each (SIGO-296).
    const lines = new JsonLines();
    const active: ActiveEventChannel = {
      channel: null,
      handleNotification: (method, rawParams) => {
        if (subState !== "open") return;
        try {
          const parsed = parseCoreEventNotification(method, rawParams, this.generation);
          emitEvent(parsed);
        } catch (error) {
          active.closeInternal(
            new CoreSessionError("stream", "protocol_error", {
              method: "events.subscribe",
              message:
                error instanceof Error ? error.message : "Invalid core event stream notification.",
              cause: error,
            }),
            true,
          );
        }
      },
      handlePayload: (payload) => {
        if (subState !== "open") return;
        try {
          for (const line of lines.push(payload)) {
            if (subState !== "open") return;
            const message = parseJsonRpcMessage(line);
            if (message.kind !== "notification") {
              throw new CoreProtocolError("Expected JSON-RPC notification on event channel.");
            }
            for (const listener of this.#notificationListeners) {
              listener({
                method: message.method,
                params: message.params,
                generation: this.generation,
                ...(active.channel !== null && { channel: active.channel }),
              });
            }
            active.handleNotification(message.method, message.params);
          }
        } catch (error) {
          active.closeInternal(
            new CoreSessionError("stream", "protocol_error", {
              method: "events.subscribe",
              message: error instanceof Error ? error.message : "Failed to decode core event.",
              cause: error,
            }),
            true,
          );
        }
      },
      closeInternal: (error, sendWireClose, discardBuffered = false) => {
        if (subState === "closed") return;
        subState = "closed";
        closedError = error;
        clearIdle();
        if (mapKey !== undefined && this.#eventChannels.get(mapKey) === active) {
          this.#eventChannels.delete(mapKey);
        }
        if (
          sendWireClose &&
          this.framed &&
          active.channel !== null &&
          active.channel > 0 &&
          this.#state === "open" &&
          !this.#socket.destroyed &&
          this.#socket.writable
        ) {
          try {
            this.#socket.write(encodeFrame(active.channel, FRAME_KIND.CLOSE, Buffer.alloc(0)));
            this.#closingChannels.add(active.channel);
          } catch {
            // Write failures are handled uniformly by the underlying socket events.
          }
        }
        for (const listener of closeListeners) listener(error);
        closeListeners.clear();
        eventListeners.clear();
        if (discardBuffered) {
          buffered.length = 0;
        }
        resolveClosed(error);
      },
    };

    const callOptions: CoreRpcCallOptions = {
      ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
      ...(options.signal && { signal: options.signal }),
    };

    await this.#callInternal(
      "events.subscribe",
      params,
      callOptions,
      (result) => {
        const parsed = parseSubscribeReply(result);
        initial = { seq: parsed.seq, terminals: parsed.terminals };
        active.channel = parsed.channel;
        mapKey = parsed.channel ?? 0;
        if (parsed.channel !== null) {
          this.#closingChannels.delete(parsed.channel);
        }
        const previous = this.#eventChannels.get(mapKey);
        if (previous && previous !== active) {
          previous.closeInternal(
            new CoreSessionError("stream", "closed", {
              method: "events.subscribe",
              message: "Superseded by a newer event subscription.",
            }),
            false,
          );
        }
        this.#eventChannels.set(mapKey, active);
        armIdle();
      },
      true,
    );

    if (!initial) {
      throw new CoreSessionError("rpc", "protocol_error", {
        method: "events.subscribe",
        message: "Missing initial events.subscribe snapshot.",
      });
    }

    const readyInitial = initial;
    return {
      channel: active.channel,
      generation: this.generation,
      initial: readyInitial,
      get state() {
        return subState;
      },
      closed,
      onEvent(listener) {
        if (subState === "closed") {
          // When reply + incremental events + CLOSE arrive in the same chunk, buffered events before close still go to the first listener in order.
          if (buffered.length > 0) {
            for (const queued of buffered.splice(0)) {
              listener(queued);
            }
          }
          return () => {};
        }
        eventListeners.add(listener);
        if (buffered.length > 0) {
          for (const queued of buffered.splice(0)) {
            if (!eventListeners.has(listener)) break;
            listener(queued);
          }
        }
        return () => {
          eventListeners.delete(listener);
        };
      },
      onClose(listener) {
        if (subState === "closed") {
          if (closedError) listener(closedError);
          return () => {};
        }
        closeListeners.add(listener);
        return () => {
          closeListeners.delete(listener);
        };
      },
      close(reason?: string) {
        active.closeInternal(
          new CoreSessionError("stream", "closed", {
            method: "events.subscribe",
            message: reason ?? "Core event subscription closed by caller.",
          }),
          true,
          true,
        );
      },
    };
  }

  /**
   * Multiplexes a logical `terminal.attach` stream (`observe` or `active`/`presize`) over this framed session:
   * - Registers the allocated `channel >= 1` synchronously when the `channel 0` RPC result parses so coalesced initial `RESIZE`/`DATA` frames never race.
   * - Closing a channel sends `FRAME_KIND.CLOSE` only for that channel and discards trailing frames until core echoes `CLOSE`.
   * - Underlying session disconnect notifies all active terminal channels so upstream stream consumers trigger recovery.
   */
  async attachTerminal(options: CoreTerminalAttachOptions): Promise<CoreTerminalChannel> {
    if (!this.framed) {
      throw new CoreProtocolError("Multiplexed terminal.attach requires a framed CoreRpcSession.");
    }
    const params = {
      terminal: options.address,
      cols: options.cols,
      rows: options.rows,
      observe: options.observe,
      resize_notifications: options.resizeNotifications,
      ...(options.history !== undefined && options.history > 0 && { history: options.history }),
    };

    const frames: CoreTerminalChannelFrame[] = [];
    let waiter: (() => void) | undefined;
    let channelNumber = 0;
    let peerClosed = false;
    let localClosed = false;
    let failure: Error | undefined;
    let discardData = false;
    let discardedOwed = 0;
    let discardCreditTimer: ReturnType<typeof setTimeout> | undefined;

    const clearDiscardTimer = () => {
      if (!discardCreditTimer) return;
      clearTimeout(discardCreditTimer);
      discardCreditTimer = undefined;
    };

    const flushDiscardedCredit = () => {
      discardCreditTimer = undefined;
      if (
        !discardedOwed ||
        localClosed ||
        peerClosed ||
        failure ||
        channelNumber <= 0 ||
        this.#state !== "open" ||
        this.#socket.destroyed ||
        !this.#socket.writable
      ) {
        return;
      }
      const grant = discardedOwed;
      discardedOwed = 0;
      const credit = Buffer.allocUnsafe(4);
      credit.writeUInt32LE(grant);
      try {
        this.#socket.write(encodeFrame(channelNumber, FRAME_KIND.CREDIT, credit));
      } catch {
        // Underlying socket errors terminate the session uniformly.
      }
    };

    const scheduleDiscardedCredit = () => {
      if (discardCreditTimer || !discardedOwed || localClosed || peerClosed || failure) return;
      discardCreditTimer = setTimeout(flushDiscardedCredit, ACTIVE_DISCARD_CREDIT_MS);
      discardCreditTimer.unref?.();
    };

    const wake = () => {
      const current = waiter;
      waiter = undefined;
      current?.();
    };

    const closeLocal = (sendWireClose: boolean) => {
      if (localClosed) return;
      localClosed = true;
      clearDiscardTimer();
      discardedOwed = 0;
      if (channelNumber > 0 && this.#attachChannels.get(channelNumber) === active) {
        this.#attachChannels.delete(channelNumber);
      }
      if (
        sendWireClose &&
        !peerClosed &&
        channelNumber > 0 &&
        this.#state === "open" &&
        !this.#socket.destroyed &&
        this.#socket.writable
      ) {
        try {
          this.#socket.write(encodeFrame(channelNumber, FRAME_KIND.CLOSE, Buffer.alloc(0)));
          this.#closingChannels.add(channelNumber);
        } catch {
          // Write failures are handled uniformly by underlying socket events.
        }
      }
      wake();
    };

    const active: ActiveAttachChannel = {
      get discardData() {
        return discardData;
      },
      pushFrame: (kind, data) => {
        if (localClosed || peerClosed || failure) return;
        frames.push({ kind, data });
        wake();
      },
      noteDiscardedData: (byteLength) => {
        if (localClosed || peerClosed || failure || byteLength <= 0) return;
        discardedOwed += byteLength;
        scheduleDiscardedCredit();
      },
      onPeerClose: () => {
        if (peerClosed) return;
        peerClosed = true;
        clearDiscardTimer();
        discardedOwed = 0;
        if (channelNumber > 0 && this.#attachChannels.get(channelNumber) === active) {
          this.#attachChannels.delete(channelNumber);
        }
        wake();
      },
      onProtocolError: (error) => {
        if (failure || localClosed) return;
        failure = error;
        closeLocal(true);
      },
      onSessionTerminated: (error) => {
        if (failure || localClosed || peerClosed) return;
        clearDiscardTimer();
        discardedOwed = 0;
        failure = error;
        wake();
      },
    };

    let attached:
      | {
          channel: number;
          terminal: Record<string, unknown>;
          resizeNotifications: boolean;
          automaticInput: boolean;
        }
      | undefined;

    await this.#callInternal(
      "terminal.attach",
      params,
      {
        ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
        ...(options.signal && { signal: options.signal }),
      },
      (result) => {
        if (
          typeof result !== "object" ||
          result === null ||
          !("channel" in result) ||
          typeof result.channel !== "number" ||
          !Number.isInteger(result.channel) ||
          result.channel < 1 ||
          result.channel > 0xffffffff ||
          !("terminal" in result) ||
          typeof result.terminal !== "object" ||
          result.terminal === null ||
          !("address" in result.terminal)
        ) {
          throw new CoreProtocolError("Unsupported core attach response.");
        }
        channelNumber = result.channel;
        const previous = this.#attachChannels.get(channelNumber);
        previous?.onPeerClose();
        this.#closingChannels.delete(channelNumber);
        this.#attachChannels.set(channelNumber, active);
        attached = {
          channel: channelNumber,
          terminal: { ...result.terminal },
          resizeNotifications:
            "resize_notifications" in result && result.resize_notifications === true,
          automaticInput: "automatic_input" in result && result.automatic_input === true,
        };
      },
      true,
    );

    if (!attached) {
      throw new CoreProtocolError("Missing core attach reply.");
    }

    const socket = this.#socket;
    const isSessionOpen = () => this.#state === "open";
    const ready = attached;

    return {
      channel: ready.channel,
      terminal: ready.terminal,
      resizeNotifications: ready.resizeNotifications,
      automaticInput: ready.automaticInput,
      get state() {
        return localClosed || peerClosed || failure ? "closed" : "open";
      },
      async nextFrame() {
        for (;;) {
          const next = frames.shift();
          if (next) return next;
          if (failure) throw failure;
          if (peerClosed || localClosed) return undefined;
          await new Promise<void>((resolve) => {
            waiter = resolve;
          });
        }
      },
      writeFrame(kind, payload, writeOptions) {
        if (localClosed || peerClosed || failure) return false;
        if (!isSessionOpen() || socket.destroyed || !socket.writable) return false;
        if (writeOptions?.checkBackpressure && socket.writableLength > 65536) return false;
        socket.write(encodeFrame(ready.channel, kind, payload));
        return true;
      },
      setDiscardData(nextDiscard) {
        discardData = nextDiscard;
        if (!nextDiscard || localClosed || peerClosed || failure) return;
        let drainedBytes = 0;
        const retained: CoreTerminalChannelFrame[] = [];
        for (const queued of frames) {
          if (queued.kind === FRAME_KIND.DATA) {
            drainedBytes += queued.data.byteLength;
          } else {
            retained.push(queued);
          }
        }
        frames.length = 0;
        frames.push(...retained);
        if (drainedBytes > 0) {
          discardedOwed += drainedBytes;
          scheduleDiscardedCredit();
        }
      },
      close() {
        closeLocal(true);
      },
    };
  }

  #callInternal(
    method: string,
    params: object,
    options: CoreRpcCallOptions,
    onResultSync?: (result: unknown) => void,
    ownsAllocatedChannel = false,
  ): Promise<unknown> {
    if (this.#state !== "open" || this.#socket.destroyed || !this.#socket.writable) {
      return Promise.reject(
        new CoreSessionError("stream", "closed", {
          method,
          message: `Core session is closed before calling ${method}.`,
        }),
      );
    }
    if (options.signal?.aborted) {
      return Promise.reject(
        new CoreSessionError("rpc", "aborted", {
          method,
          cause: options.signal.reason,
        }),
      );
    }

    const id = this.#nextId++;
    const startedAt = Date.now();
    const timeoutMs = options.timeoutMs ?? this.#defaultRpcTimeoutMs;
    const write = options.write ?? false;

    return new Promise<unknown>((resolve, reject) => {
      const removeCall = (): { entry: PendingRpc; dispatched: boolean } | undefined => {
        const pendingEntry = this.#pending.get(id);
        if (pendingEntry) {
          this.#pending.delete(id);
          detachPendingRpc(pendingEntry);
          return { entry: pendingEntry, dispatched: true };
        }
        const queuedIndex = this.#writeQueue.findIndex((item) => item.id === id);
        if (queuedIndex >= 0) {
          const [queuedEntry] = this.#writeQueue.splice(queuedIndex, 1);
          if (queuedEntry) {
            detachPendingRpc(queuedEntry);
            return { entry: queuedEntry, dispatched: false };
          }
        }
        return undefined;
      };

      const timer = setTimeout(() => {
        const removed = removeCall();
        if (!removed) return;
        if (removed.dispatched && ownsAllocatedChannel && this.framed && this.#state === "open") {
          this.#abortedChannelRpcs.add(id);
        }
        removed.entry.reject(
          new CoreSessionError("rpc", "timeout", {
            method,
            durationMs: Date.now() - startedAt,
            outcomeUnknown: removed.dispatched && write,
          }),
        );
        if (removed.dispatched) {
          this.#flushWriteQueue();
        }
        // On a persistent session with heartbeat monitoring enabled, if a single RPC times out with no other session activity during that window, trigger an independent active probe in the background:
        // if another reply arrived or the probe passes immediately, the session stays open; if core is frozen, disconnect is detected promptly.
        if (
          removed.dispatched &&
          this.#state === "open" &&
          !this.#paused &&
          this.#idleHeartbeatMs !== undefined &&
          this.#lastActivityAt <= startedAt
        ) {
          void this.probeNow("manual").catch(() => undefined);
        }
      }, timeoutMs);

      const onAbort = options.signal
        ? () => {
            const removed = removeCall();
            if (!removed) return;
            if (
              removed.dispatched &&
              ownsAllocatedChannel &&
              this.framed &&
              this.#state === "open"
            ) {
              this.#abortedChannelRpcs.add(id);
            }
            removed.entry.reject(
              new CoreSessionError("rpc", "aborted", {
                method,
                durationMs: Date.now() - startedAt,
                outcomeUnknown: removed.dispatched && write,
                cause: options.signal?.reason,
              }),
            );
            if (removed.dispatched) {
              this.#flushWriteQueue();
            }
          }
        : undefined;

      if (options.signal && onAbort) {
        options.signal.addEventListener("abort", onAbort, { once: true });
      }

      const queued: QueuedRpc = {
        id,
        method,
        params,
        startedAt,
        write,
        timer,
        signal: options.signal,
        onAbort,
        onResultSync,
        resolve,
        reject,
      };

      if (this.#waitingDrain || this.#pending.size >= this.#maxInFlight) {
        this.#writeQueue.push(queued);
        return;
      }

      this.#dispatchRpc(queued);
    });
  }

  #dispatchRpc(queued: QueuedRpc): void {
    this.#pending.set(queued.id, queued);
    const payload = Buffer.from(encodeJsonRpcRequest(queued.id, queued.method, queued.params));
    const wire = this.framed
      ? encodeFrame(0, FRAME_KIND.DATA, payload)
      : Buffer.concat([payload, Buffer.from("\n")]);
    try {
      const ok = this.#socket.write(wire);
      if (!ok && !this.#waitingDrain && this.#state === "open") {
        this.#waitingDrain = true;
        this.#socket.once("drain", this.#onSocketDrain);
      }
    } catch (error) {
      const entry = this.#pending.get(queued.id);
      if (entry) {
        this.#pending.delete(queued.id);
        clearTimeout(entry.timer);
        if (entry.signal && entry.onAbort) {
          entry.signal.removeEventListener("abort", entry.onAbort);
        }
        entry.reject(
          new CoreSessionError("stream", "closed", {
            method: entry.method,
            durationMs: Date.now() - entry.startedAt,
            outcomeUnknown: entry.write,
            cause: error,
          }),
        );
      }
      this.#flushWriteQueue();
    }
  }

  #flushWriteQueue(): void {
    while (
      this.#state === "open" &&
      !this.#waitingDrain &&
      this.#pending.size < this.#maxInFlight &&
      this.#writeQueue.length > 0
    ) {
      const next = this.#writeQueue.shift();
      if (!next) break;
      this.#dispatchRpc(next);
    }
  }

  readonly #onSocketDrain = (): void => {
    this.#waitingDrain = false;
    this.#flushWriteQueue();
  };

  /** Registers a protocol-layer `CREDIT` flow-control listener. */
  addCreditListener(listener: CoreSessionCreditListener): () => void {
    this.#creditListeners.add(listener);
    return () => {
      this.#creditListeners.delete(listener);
    };
  }

  /** Registers a server notification listener (`event` / `missed` / `heartbeat`). */
  addNotificationListener(listener: CoreSessionNotificationListener): () => void {
    this.#notificationListeners.add(listener);
    return () => {
      this.#notificationListeners.delete(listener);
    };
  }

  /** Registers a heartbeat probe event listener. */
  addHeartbeatListener(listener: CoreSessionHeartbeatListener): () => void {
    this.#heartbeatListeners.add(listener);
    return () => {
      this.#heartbeatListeners.delete(listener);
    };
  }

  /** Registers a close listener. */
  addCloseListener(listener: CoreSessionCloseListener): () => void {
    this.#closeListeners.add(listener);
    return () => {
      this.#closeListeners.delete(listener);
    };
  }

  /** Pauses idle heartbeat monitoring (system sleep does not count toward inactivity or consecutive failures). */
  pauseHeartbeat(): void {
    if (this.#state !== "open") return;
    this.#paused = true;
    this.#clearIdleTimer();
    this.#cancelProbe();
  }

  /**
   * Resumes idle heartbeat monitoring (called on system wake).
   * By default performs an immediate independent active check and returns whether the session is still alive with the same identity.
   */
  async resumeHeartbeat(options: { probe?: boolean; signal?: AbortSignal } = {}): Promise<boolean> {
    if (this.#state !== "open") return false;
    this.#paused = false;
    this.#lastActivityAt = Date.now();
    if (options.probe === false) {
      this.#scheduleIdleProbe();
      return true;
    }
    try {
      await this.probeNow("wake", options.signal);
      return this.#state === "open";
    } catch {
      // Probe failure has already terminated the session at the corresponding stage inside probeNow; return false consistently here.
      return false;
    }
  }

  /**
   * Runs an independent active probe: opens a short-lived connection for a `hello` handshake and verifies permanent identity.
   * Concurrent calls share the same probe round to avoid opening multiple probe connections at once.
   */
  probeNow(
    trigger: CoreHeartbeatTrigger = "manual",
    signal?: AbortSignal,
  ): Promise<{ coreId: string; coreName: string | null }> {
    if (this.#state !== "open") {
      return Promise.reject(
        new CoreSessionError("heartbeat", "closed", {
          message: "Core session is closed before probing.",
        }),
      );
    }
    if (this.#paused) {
      return Promise.reject(
        new CoreSessionError("heartbeat", "aborted", {
          message: "Core heartbeat is paused.",
        }),
      );
    }
    if (this.#probing) return this.#probing.result;

    const controller = new AbortController();
    const probeSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    const startedAt = Date.now();
    const result = probeCoreAlive(this.path, {
      expectedCoreId: this.coreId,
      timeoutMs: this.#probeTimeoutMs,
      signal: probeSignal,
    })
      .then((result) => {
        const durationMs = Date.now() - startedAt;
        if (this.#state === "open" && !probeSignal.aborted) {
          this.#lastActivityAt = Date.now();
          this.#emitHeartbeat({
            trigger,
            generation: this.generation,
            outcome: "ok",
            durationMs,
          });
          this.#scheduleIdleProbe();
        }
        return result;
      })
      .catch((error: unknown) => {
        const durationMs = Date.now() - startedAt;
        if (probeSignal.aborted) throw error;
        if (error instanceof CoreIdentityChangedError) {
          this.#emitHeartbeat({
            trigger,
            generation: this.generation,
            outcome: "identity_changed",
            durationMs,
            code: "identity_changed",
          });
          this.#terminate("identity", "identity_changed", error.message, error);
          throw error;
        }
        const code: CoreSessionErrorCode =
          error instanceof CoreSessionError ? error.code : "timeout";
        this.#emitHeartbeat({
          trigger,
          generation: this.generation,
          outcome: "failed",
          durationMs,
          code,
        });
        this.#terminate(
          "heartbeat",
          code,
          error instanceof Error ? error.message : "Core active liveness probe failed.",
          error,
        );
        throw error;
      })
      .finally(() => {
        if (this.#probing?.controller === controller) this.#probing = undefined;
      });

    this.#probing = { controller, result };
    return result;
  }

  #cancelProbe(): void {
    const probe = this.#probing;
    // Detach before aborting so wake starts a fresh probe even if the old promise has not settled.
    this.#probing = undefined;
    probe?.controller.abort();
  }

  /** Closes the session proactively (idempotent). */
  close(reason?: string): void {
    this.#terminate("stream", "closed", reason ?? "Core session closed by caller.");
  }

  readonly #onData = (chunk: Buffer): void => {
    if (this.#state !== "open") return;
    this.#buffer = this.#buffer.length > 0 ? Buffer.concat([this.#buffer, chunk]) : chunk;
    this.#drainBuffer();
  };

  readonly #onSocketError = (error: Error): void => {
    this.#terminate("stream", "closed", error.message, error);
  };

  readonly #onSocketClose = (): void => {
    this.#terminate("stream", "closed", "Core socket closed.");
  };

  #drainBuffer(): void {
    try {
      if (this.framed) {
        const buf = this.#buffer;
        let offset = 0;
        try {
          while (this.#state === "open" && buf.length - offset >= HEADER_BYTES) {
            const channel = buf.readUInt32LE(offset);
            const kind = buf.readUInt8(offset + 4);
            const length = buf.readUInt32LE(offset + 5);
            if (length > MAX_MESSAGE_BYTES) {
              offset = buf.length;
              this.#terminate("stream", "protocol_error", "Core frame exceeds limit.");
              return;
            }
            if (buf.length - offset < HEADER_BYTES + length) break;
            const payloadStart = offset + HEADER_BYTES;
            offset = payloadStart + length;
            const payload = buf.subarray(payloadStart, offset);
            if (channel === 0 && kind === FRAME_KIND.DATA) {
              this.#handlePayload(payload);
              continue;
            }
            if (channel === 0 && kind === FRAME_KIND.CREDIT) {
              if (payload.length !== 4) {
                offset = buf.length;
                this.#terminate("stream", "protocol_error", "Invalid CREDIT frame on channel 0.");
                return;
              }
              this.#lastActivityAt = Date.now();
              this.#scheduleIdleProbe();
              this.#emitCredit(0, payload.readUInt32LE(0));
              continue;
            }
            if (channel > 0) {
              const eventChannel = this.#eventChannels.get(channel);
              if (eventChannel) {
                this.#lastActivityAt = Date.now();
                this.#scheduleIdleProbe();
                if (kind === FRAME_KIND.DATA) {
                  eventChannel.handlePayload(payload);
                } else if (kind === FRAME_KIND.CLOSE) {
                  eventChannel.closeInternal(
                    new CoreSessionError("stream", "closed", {
                      method: "events.subscribe",
                      message: "Core closed event subscription channel.",
                    }),
                    false,
                  );
                } else if (kind === FRAME_KIND.CREDIT) {
                  if (payload.length !== 4) {
                    eventChannel.closeInternal(
                      new CoreSessionError("stream", "protocol_error", {
                        method: "events.subscribe",
                        message: `Invalid CREDIT frame length ${payload.length} on event channel ${channel}.`,
                      }),
                      true,
                    );
                  } else {
                    this.#emitCredit(channel, payload.readUInt32LE(0));
                  }
                } else {
                  eventChannel.closeInternal(
                    new CoreSessionError("stream", "protocol_error", {
                      method: "events.subscribe",
                      message: `Unexpected frame kind ${kind} on event channel ${channel}.`,
                    }),
                    true,
                  );
                }
                continue;
              }
              const attachChannel = this.#attachChannels.get(channel);
              if (attachChannel) {
                this.#lastActivityAt = Date.now();
                this.#scheduleIdleProbe();
                if (kind === FRAME_KIND.DATA && attachChannel.discardData) {
                  attachChannel.noteDiscardedData(length);
                } else if (kind === FRAME_KIND.DATA || kind === FRAME_KIND.RESIZE) {
                  attachChannel.pushFrame(kind, Buffer.from(payload));
                } else if (kind === FRAME_KIND.CLOSE) {
                  attachChannel.onPeerClose();
                } else if (kind === FRAME_KIND.CREDIT) {
                  if (payload.length !== 4) {
                    attachChannel.onProtocolError(
                      new CoreProtocolError(
                        `Invalid CREDIT frame length ${payload.length} on attach channel ${channel}.`,
                      ),
                    );
                  } else {
                    this.#emitCredit(channel, payload.readUInt32LE(0));
                  }
                } else {
                  attachChannel.onProtocolError(
                    new CoreProtocolError(
                      `Unsupported core viewer frame kind ${kind} on channel ${channel}.`,
                    ),
                  );
                }
                continue;
              }
              if (this.#closingChannels.has(channel)) {
                // Channel closed by this side: frames sent by core before receiving CLOSE still arrive normally and are discarded; retire the channel ID only when CLOSE is echoed.
                if (kind === FRAME_KIND.CLOSE) this.#closingChannels.delete(channel);
                continue;
              }
              if (kind === FRAME_KIND.CLOSE || kind === FRAME_KIND.CREDIT) {
                // Peer CLOSE/CREDIT echo received after actively unsubscribing with CLOSE: safely ignore and keep the control session open.
                continue;
              }
            }
            offset = buf.length;
            this.#terminate(
              "stream",
              "protocol_error",
              `Unexpected control frame on channel ${channel} kind ${kind}.`,
            );
            return;
          }
        } finally {
          if (offset >= buf.length) {
            this.#buffer = EMPTY_BUFFER;
          } else if (offset > 0) {
            // Detach small trailing partial frame bytes so large 64 KiB socket slabs are never pinned across turns.
            this.#buffer = Buffer.from(buf.subarray(offset));
          }
        }
      } else {
        while (this.#state === "open" && this.#buffer.length > 0) {
          const newline = this.#buffer.indexOf(10);
          if (newline < 0) {
            if (this.#buffer.length > MAX_MESSAGE_BYTES) {
              this.#terminate("stream", "protocol_error", "Core line exceeds limit.");
            }
            return;
          }
          if (newline > MAX_MESSAGE_BYTES) {
            this.#terminate("stream", "protocol_error", "Core line exceeds limit.");
            return;
          }
          const line = this.#buffer.subarray(0, newline);
          this.#buffer = this.#buffer.subarray(newline + 1);
          this.#handlePayload(line);
        }
      }
    } catch (error) {
      this.#terminate(
        "stream",
        "protocol_error",
        error instanceof Error ? error.message : "Failed to decode core message.",
        error,
      );
    }
  }

  #handlePayload(payload: Buffer): void {
    if (this.#state !== "open") return;
    this.#lastActivityAt = Date.now();
    this.#scheduleIdleProbe();
    const message = parseJsonRpcMessage(payload);
    if (message.kind === "notification") {
      const notification: CoreSessionNotification = {
        method: message.method,
        params: message.params,
        generation: this.generation,
      };
      for (const listener of this.#notificationListeners) {
        listener(notification);
      }
      const channelZeroSub = this.#eventChannels.get(0);
      channelZeroSub?.handleNotification(message.method, message.params);
      return;
    }

    const entry = this.#pending.get(message.id);
    if (!entry) {
      // If an in-flight channel-allocating RPC timed out or aborted before reply, immediately send CLOSE for its newly allocated channel so trailing frames are discarded cleanly.
      if (this.#abortedChannelRpcs.delete(message.id)) {
        if (
          message.kind === "result" &&
          this.framed &&
          this.#state === "open" &&
          typeof message.result === "object" &&
          message.result !== null &&
          "channel" in message.result &&
          typeof message.result.channel === "number" &&
          Number.isInteger(message.result.channel) &&
          message.result.channel >= 1 &&
          message.result.channel <= 0xffffffff &&
          !this.#socket.destroyed &&
          this.#socket.writable
        ) {
          const orphanChannel = message.result.channel;
          try {
            this.#socket.write(encodeFrame(orphanChannel, FRAME_KIND.CLOSE, Buffer.alloc(0)));
            this.#closingChannels.add(orphanChannel);
          } catch {
            // Write failures are handled uniformly by underlying socket events.
          }
        }
      }
      return;
    }
    this.#pending.delete(message.id);
    clearTimeout(entry.timer);
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener("abort", entry.onAbort);
    }
    this.#flushWriteQueue();
    if (message.kind === "error") {
      entry.reject(
        new CoreRpcError(message.error.kind, {
          ...(message.error.rpcCode !== undefined && { rpcCode: message.error.rpcCode }),
          method: entry.method,
          message: message.error.message,
        }),
      );
      return;
    }
    if (entry.onResultSync) {
      try {
        entry.onResultSync(message.result);
      } catch (error) {
        entry.reject(
          error instanceof Error
            ? error
            : new CoreSessionError("rpc", "protocol_error", {
                method: entry.method,
                cause: error,
              }),
        );
        return;
      }
    }
    entry.resolve(message.result);
  }

  #clearIdleTimer(): void {
    if (this.#idleTimer) {
      clearTimeout(this.#idleTimer);
      this.#idleTimer = undefined;
    }
  }

  #scheduleIdleProbe(): void {
    this.#clearIdleTimer();
    if (
      this.#state !== "open" ||
      this.#paused ||
      this.#idleHeartbeatMs === undefined ||
      this.#idleHeartbeatMs <= 0
    ) {
      return;
    }
    this.#idleTimer = setTimeout(() => {
      this.#idleTimer = undefined;
      if (this.#state !== "open" || this.#paused) return;
      void this.probeNow("idle").catch(() => {
        // On probe failure, probeNow already closed the session at the corresponding stage and notified listeners; avoid unhandled rejection.
      });
    }, this.#idleHeartbeatMs);
  }

  #emitHeartbeat(event: CoreHeartbeatEvent): void {
    for (const listener of this.#heartbeatListeners) {
      listener(event);
    }
  }

  #emitCredit(channel: number, bytes: number): void {
    const event: CoreSessionCreditEvent = { channel, bytes };
    for (const listener of this.#creditListeners) {
      listener(event);
    }
  }

  #terminate(
    stage: CoreSessionErrorStage,
    code: CoreSessionErrorCode,
    message: string,
    cause?: unknown,
  ): void {
    if (this.#state === "closed") return;
    this.#state = "closed";
    this.#waitingDrain = false;
    this.#clearIdleTimer();
    this.#cancelProbe();
    this.#socket.off("data", this.#onData);
    this.#socket.off("drain", this.#onSocketDrain);
    this.#socket.off("error", this.#onSocketError);
    this.#socket.off("close", this.#onSocketClose);
    if (!this.#socket.destroyed) this.#socket.destroy();

    const sessionError = new CoreSessionError(stage, code, {
      message,
      ...(cause !== undefined && { cause }),
    });

    for (const entry of this.#pending.values()) {
      clearTimeout(entry.timer);
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener("abort", entry.onAbort);
      }
      entry.reject(
        new CoreSessionError(stage, code, {
          method: entry.method,
          durationMs: Date.now() - entry.startedAt,
          outcomeUnknown: entry.write,
          message,
          ...(cause !== undefined && { cause }),
        }),
      );
    }
    this.#pending.clear();

    for (const entry of this.#writeQueue.splice(0)) {
      clearTimeout(entry.timer);
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener("abort", entry.onAbort);
      }
      entry.reject(
        new CoreSessionError(stage, code, {
          method: entry.method,
          durationMs: Date.now() - entry.startedAt,
          outcomeUnknown: false,
          message,
          ...(cause !== undefined && { cause }),
        }),
      );
    }

    for (const eventChannel of this.#eventChannels.values()) {
      eventChannel.closeInternal(sessionError, false);
    }
    this.#eventChannels.clear();

    for (const attachChannel of this.#attachChannels.values()) {
      attachChannel.onSessionTerminated(sessionError);
    }
    this.#attachChannels.clear();
    this.#closingChannels.clear();
    this.#abortedChannelRpcs.clear();

    for (const listener of this.#closeListeners) {
      listener(sessionError);
    }
    this.#closeListeners.clear();
    this.#notificationListeners.clear();
    this.#heartbeatListeners.clear();
    this.#creditListeners.clear();
    this.#resolveClosed(sessionError);
  }
}

/** Independent active probe: opens a short-lived connection only for a `hello` handshake and identity check, used after idle heartbeat timeout, slow RPCs, or system wake. */
export async function probeCoreAlive(
  path: string,
  options: {
    expectedCoreId?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<{ coreId: string; coreName: string | null }> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const socket = await connectSocket(path, timeoutMs, options.signal);
  try {
    const { identity } = await performHandshake(socket, timeoutMs, false, options.signal);
    if (options.expectedCoreId && identity.id !== options.expectedCoreId) {
      throw new CoreIdentityChangedError({
        expectedCoreId: options.expectedCoreId,
        actualCoreId: identity.id,
      });
    }
    return { coreId: identity.id, coreName: identity.name };
  } finally {
    socket.destroy();
  }
}

function connectSocket(path: string, timeoutMs: number, signal?: AbortSignal): Promise<Socket> {
  if (signal?.aborted) {
    return Promise.reject(new CoreSessionError("connect", "aborted", { cause: signal.reason }));
  }
  const startedAt = Date.now();
  return new Promise<Socket>((resolve, reject) => {
    const socket = createConnection({ path });
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      socket.off("connect", onConnect);
      socket.off("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };

    const fail = (code: CoreSessionErrorCode, message: string, cause?: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(
        new CoreSessionError("connect", code, {
          durationMs: Date.now() - startedAt,
          message,
          ...(cause !== undefined && { cause }),
        }),
      );
    };

    const onConnect = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(socket);
    };

    const onError = (error: Error) => {
      fail("connect_failed", error.message, error);
    };

    const onAbort = () => {
      fail("aborted", "Core connection aborted.", signal?.reason);
    };

    const timer = setTimeout(() => {
      fail("timeout", "Core connection timed out.");
    }, timeoutMs);

    socket.once("connect", onConnect);
    socket.once("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function performHandshake(
  socket: Socket,
  timeoutMs: number,
  requireFramed: boolean,
  signal?: AbortSignal,
): Promise<{ identity: ReturnType<typeof parseHandshakeResult>; remainder: Buffer }> {
  if (signal?.aborted) {
    return Promise.reject(new CoreSessionError("handshake", "aborted", { cause: signal.reason }));
  }
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    let buffer: Buffer = Buffer.alloc(0);
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
      signal?.removeEventListener("abort", onAbort);
    };

    const fail = (code: CoreSessionErrorCode, message: string, cause?: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new CoreSessionError("handshake", code, {
          durationMs: Date.now() - startedAt,
          message,
          ...(cause !== undefined && { cause }),
        }),
      );
    };

    const onData = (chunk: Buffer) => {
      buffer = buffer.length > 0 ? Buffer.concat([buffer, chunk]) : chunk;
      const newline = buffer.indexOf(10);
      if (newline < 0) {
        if (buffer.length > MAX_MESSAGE_BYTES) {
          fail("protocol_error", "Core handshake line exceeds limit.");
        }
        return;
      }
      if (newline > MAX_MESSAGE_BYTES) {
        fail("protocol_error", "Core handshake line exceeds limit.");
        return;
      }
      const line = buffer.subarray(0, newline);
      const remainder = buffer.subarray(newline + 1);
      try {
        const message = parseJsonRpcMessage(line);
        if (message.kind !== "result" || message.id !== 1) {
          fail("handshake_failed", "Unexpected core handshake reply.");
          return;
        }
        const identity = parseHandshakeResult(message.result);
        if (requireFramed && !identity.framed) {
          fail("framed_unsupported", "Core did not accept framed mode.");
          return;
        }
        settled = true;
        cleanup();
        resolve({ identity, remainder });
      } catch (error) {
        fail(
          "handshake_failed",
          error instanceof Error ? error.message : "Unsupported core handshake.",
          error,
        );
      }
    };

    const onError = (error: Error) => {
      fail("closed", error.message, error);
    };

    const onClose = () => {
      fail("closed", "Core socket closed during handshake.");
    };

    const onAbort = () => {
      fail("aborted", "Core handshake aborted.", signal?.reason);
    };

    const timer = setTimeout(() => {
      fail("timeout", "Core handshake timed out.");
    }, timeoutMs);

    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onClose);
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      socket.write(encodeJsonRpcRequest(1, "hello", { generation: 1, framed: true }) + "\n");
    } catch (error) {
      fail("closed", "Failed to write core handshake.", error);
    }
  });
}

function parseNonNegativeSeq(value: unknown): number {
  if (typeof value !== "object" || value === null || !("seq" in value)) {
    throw new CoreProtocolError("Missing core event sequence.");
  }
  const { seq } = value;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) {
    throw new CoreProtocolError("Invalid core event sequence.");
  }
  return seq;
}

function parseSubscribeReply(value: unknown): {
  channel: number | null;
  seq: number;
  terminals: unknown[];
} {
  const seq = parseNonNegativeSeq(value);
  if (typeof value !== "object" || value === null || !("terminals" in value)) {
    throw new CoreProtocolError("Missing core event snapshot.");
  }
  if (!Array.isArray(value.terminals)) {
    throw new CoreProtocolError("Invalid core event snapshot terminals.");
  }
  let channel: number | null = null;
  if ("channel" in value && value.channel !== null && value.channel !== undefined) {
    if (
      typeof value.channel !== "number" ||
      !Number.isInteger(value.channel) ||
      value.channel < 1 ||
      value.channel > 0xffffffff
    ) {
      throw new CoreProtocolError("Invalid core event channel.");
    }
    channel = value.channel;
  }
  return { channel, seq, terminals: value.terminals };
}

function parseCoreEventNotification(
  method: string,
  params: unknown,
  generation: number,
): CoreEventNotification {
  if (method === "heartbeat") {
    return { kind: "heartbeat", generation };
  }
  if (method === "missed") {
    const seq = parseNonNegativeSeq(params);
    if (
      typeof params !== "object" ||
      params === null ||
      !("terminals" in params) ||
      !Array.isArray(params.terminals)
    ) {
      throw new CoreProtocolError("Invalid core missed snapshot.");
    }
    return { kind: "missed", seq, terminals: params.terminals, generation };
  }
  if (method === "event") {
    const seq = parseNonNegativeSeq(params);
    if (
      typeof params !== "object" ||
      params === null ||
      !("type" in params) ||
      typeof params.type !== "string"
    ) {
      throw new CoreProtocolError("Invalid core event notification.");
    }
    const terminal =
      "terminal" in params && typeof params.terminal === "string" ? params.terminal : "";
    return {
      kind: "event",
      seq,
      type: params.type,
      terminal,
      data: "data" in params ? params.data : undefined,
      generation,
    };
  }
  throw new CoreProtocolError(`Unknown core event notification: ${method}.`);
}
