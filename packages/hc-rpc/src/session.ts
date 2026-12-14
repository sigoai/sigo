import type { Socket } from "node:net";

import {
  CoreSessionError,
  type CoreSessionErrorCode,
  type CoreSessionErrorStage,
} from "./errors.ts";
import { encodeFrame, FRAME_KIND, parseJsonRpcMessage } from "./framing.ts";
import { TerminalAttachments } from "./session-attachments.ts";
import { RpcCalls } from "./session-call.ts";
import { openCoreSessionInit, type CoreSessionInit } from "./session-connect.ts";
import { EventSubscriptions } from "./session-events.ts";
import { drainFrames } from "./session-frames.ts";
import { HeartbeatMonitor } from "./session-heartbeat.ts";
import { terminateSession } from "./session-terminate.ts";
import {
  type CoreEventSubscribeOptions,
  type CoreEventSubscription,
  type CoreHeartbeatEvent,
  type CoreHeartbeatTrigger,
  type CoreRpcCallOptions,
  type CoreRpcSessionOptions,
  type CoreSessionCloseListener,
  type CoreSessionCreditEvent,
  type CoreSessionCreditListener,
  type CoreSessionHeartbeatListener,
  type CoreSessionNotification,
  type CoreSessionNotificationListener,
  type CoreTerminalAttachOptions,
  type CoreTerminalChannel,
} from "./session-types.ts";

export { probeCoreAlive } from "./session-handshake.ts";
export {
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_HANDSHAKE_TIMEOUT_MS,
  DEFAULT_IDLE_HEARTBEAT_MS,
  DEFAULT_MAX_BUFFERED_EVENTS,
  DEFAULT_MAX_IN_FLIGHT,
  DEFAULT_PROBE_TIMEOUT_MS,
  DEFAULT_RPC_TIMEOUT_MS,
} from "./session-types.ts";
export type {
  CoreEventNotification,
  CoreEventSubscribeOptions,
  CoreEventSubscription,
  CoreHeartbeatEvent,
  CoreHeartbeatTrigger,
  CoreRpcCallOptions,
  CoreRpcSessionOptions,
  CoreSessionCloseListener,
  CoreSessionCreditEvent,
  CoreSessionCreditListener,
  CoreSessionHeartbeatListener,
  CoreSessionNotification,
  CoreSessionNotificationListener,
  CoreTerminalAttachOptions,
  CoreTerminalChannel,
  CoreTerminalChannelFrame,
} from "./session-types.ts";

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
  readonly sizeControl: boolean;
  readonly framed: boolean;
  readonly generation: number;
  readonly closed: Promise<CoreSessionError>;

  readonly #socket: Socket;
  readonly #defaultRpcTimeoutMs: number;
  readonly #heartbeat: HeartbeatMonitor;
  readonly #maxInFlight: number;
  readonly #calls: RpcCalls;
  readonly #events: EventSubscriptions;
  readonly #attachments: TerminalAttachments;
  /** Dispatched RPC IDs (`events.subscribe` / `terminal.attach`) cancelled or timed out before reply: retire their allocated channel on late reply. */
  readonly #abortedChannelRpcs = new Set<number>();
  /** Framed channels where this side has sent CLOSE and is awaiting the echo: discard in-flight frames meanwhile and retire the channel ID once echoed. */
  readonly #closingChannels = new Set<number>();
  readonly #notificationListeners = new Set<CoreSessionNotificationListener>();
  readonly #heartbeatListeners = new Set<CoreSessionHeartbeatListener>();
  readonly #creditListeners = new Set<CoreSessionCreditListener>();
  readonly #closeListeners = new Set<CoreSessionCloseListener>();

  #state: "open" | "closed" = "open";
  #buffer: Buffer;
  #resolveClosed!: (error: CoreSessionError) => void;

  private constructor(init: CoreSessionInit) {
    this.path = init.path;
    this.#socket = init.socket;
    this.coreId = init.coreId;
    this.coreName = init.coreName;
    this.sizeControl = init.sizeControl;
    this.framed = init.framed;
    this.generation = init.generation;
    this.#buffer = init.remainder;
    this.#defaultRpcTimeoutMs = init.defaultRpcTimeoutMs;
    this.#maxInFlight = init.maxInFlight;
    this.closed = new Promise<CoreSessionError>((resolve) => {
      this.#resolveClosed = resolve;
    });
    if (init.onNotification) this.#notificationListeners.add(init.onNotification);
    if (init.onHeartbeat) this.#heartbeatListeners.add(init.onHeartbeat);
    if (init.onCredit) this.#creditListeners.add(init.onCredit);
    if (init.onClose) this.#closeListeners.add(init.onClose);

    this.#calls = new RpcCalls({
      framed: this.framed,
      maxInFlight: this.#maxInFlight,
      defaultRpcTimeoutMs: this.#defaultRpcTimeoutMs,
      isOpen: () => this.#state === "open",
      canWrite: () => !this.#socket.destroyed && this.#socket.writable,
      write: (data) => this.#socket.write(data),
      onceDrain: (callback) => this.#socket.once("drain", callback),
      probe: () => {
        void this.#heartbeat.probe("manual").catch(() => undefined);
      },
      heartbeatPaused: () => this.#heartbeat.paused,
      heartbeatLastActivity: () => this.#heartbeat.lastActivityAt,
      markAbortedChannelRpc: (id) => this.#abortedChannelRpcs.add(id),
    });

    this.#heartbeat = new HeartbeatMonitor(
      {
        path: this.path,
        coreId: this.coreId,
        generation: this.generation,
        probeTimeoutMs: init.probeTimeoutMs,
        isOpen: () => this.#state === "open",
        emitHeartbeat: (event) => this.#emitHeartbeat(event),
        terminate: (stage, code, message, cause) => this.#terminate(stage, code, message, cause),
      },
      init.idleHeartbeatMs,
    );

    this.#events = new EventSubscriptions({
      generation: this.generation,
      framed: this.framed,
      isOpen: () => this.#state === "open",
      canWrite: () => !this.#socket.destroyed && this.#socket.writable,
      writeFrame: (channel, kind, payload) => {
        this.#socket.write(encodeFrame(channel, kind, payload));
        return true;
      },
      addClosing: (channel) => this.#closingChannels.add(channel),
      hasClosing: (channel) => this.#closingChannels.has(channel),
      deleteClosing: (channel) => this.#closingChannels.delete(channel),
      call: (method, params, options, onResultSync, ownsAllocatedChannel) =>
        this.#calls.call(method, params, options, onResultSync, ownsAllocatedChannel),
      notification: (method, params, channel) =>
        this.#dispatchNotification(method, params, channel),
      credit: (channel, bytes) => this.#emitCredit(channel, bytes),
    });
    this.#attachments = new TerminalAttachments({
      framed: this.framed,
      isOpen: () => this.#state === "open",
      canWrite: () => !this.#socket.destroyed && this.#socket.writable,
      writableLength: () => this.#socket.writableLength,
      writeFrame: (channel, kind, payload) => {
        this.#socket.write(encodeFrame(channel, kind, payload));
        return true;
      },
      addClosing: (channel) => this.#closingChannels.add(channel),
      deleteClosing: (channel) => this.#closingChannels.delete(channel),
      call: (method, params, options, onResultSync, ownsAllocatedChannel) =>
        this.#calls.call(method, params, options, onResultSync, ownsAllocatedChannel),
    });

    this.#socket.on("data", this.#onData);
    this.#socket.once("error", this.#onSocketError);
    this.#socket.once("close", this.#onSocketClose);

    if (this.#buffer.length > 0) {
      this.#drainBuffer();
    }
    this.#heartbeat.touch();
  }

  get state(): "open" | "closed" {
    return this.#state;
  }

  get paused(): boolean {
    return this.#heartbeat.paused;
  }

  get pendingCount(): number {
    return this.#calls.pendingCount;
  }

  get queuedCount(): number {
    return this.#calls.queuedCount;
  }

  get lastActivityAt(): number {
    return this.#heartbeat.lastActivityAt;
  }

  /** Connects a long-lived session: connects socket, runs hello handshake, and verifies identity in stages, returning a typed error on any failure. */
  static async connect(path: string, options: CoreRpcSessionOptions = {}): Promise<CoreRpcSession> {
    return new CoreRpcSession(await openCoreSessionInit(path, options));
  }

  /** Sends an RPC on `channel 0` with independent timing and cancellation. */
  call(method: string, params: object = {}, options: CoreRpcCallOptions = {}): Promise<unknown> {
    return this.#calls.call(method, params, options);
  }

  async subscribeEvents(options: CoreEventSubscribeOptions = {}): Promise<CoreEventSubscription> {
    return this.#events.subscribe(options);
  }

  /**
   * Multiplexes a logical `terminal.attach` stream (`observe` or `active`/`presize`) over this framed session:
   * - Registers the allocated `channel >= 1` synchronously when the `channel 0` RPC result parses so coalesced initial `RESIZE`/`DATA` frames never race.
   * - Closing a channel sends `FRAME_KIND.CLOSE` only for that channel and discards trailing frames until core echoes `CLOSE`.
   * - Underlying session disconnect notifies all active terminal channels so upstream stream consumers trigger recovery.
   */
  async attachTerminal(options: CoreTerminalAttachOptions): Promise<CoreTerminalChannel> {
    return this.#attachments.attachTerminal(options);
  }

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
    this.#heartbeat.pause();
  }

  /**
   * Resumes idle heartbeat monitoring (called on system wake).
   * By default performs an immediate independent active check and returns whether the session is still alive with the same identity.
   */
  resumeHeartbeat(options: { probe?: boolean; signal?: AbortSignal } = {}): Promise<boolean> {
    return this.#heartbeat.resume(options);
  }

  /**
   * Runs an independent active probe: opens a short-lived connection for a `hello` handshake and verifies permanent identity.
   * Concurrent calls share the same probe round to avoid opening multiple probe connections at once.
   */
  probeNow(
    trigger: CoreHeartbeatTrigger = "manual",
    signal?: AbortSignal,
  ): Promise<{ coreId: string; coreName: string | null }> {
    return this.#heartbeat.probe(trigger, signal);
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
    this.#buffer = drainFrames(this.#buffer, {
      framed: this.framed,
      isOpen: () => this.#state === "open",
      onControlPayload: (payload) => this.#handlePayload(payload),
      onControlCredit: (bytes) => {
        this.#heartbeat.touch();
        this.#emitCredit(0, bytes);
      },
      routeChannel: (channel, kind, payload) => {
        if (this.#events.handles(channel)) {
          this.#heartbeat.touch();
          this.#events.handleFrame(channel, kind, payload, FRAME_KIND.CLOSE, FRAME_KIND.CREDIT);
          return true;
        }
        if (this.#attachments.handles(channel)) {
          this.#heartbeat.touch();
          this.#attachments.handleFrame(channel, kind, payload, FRAME_KIND.CLOSE);
          return true;
        }
        return false;
      },
      hasClosing: (channel) => this.#closingChannels.has(channel),
      deleteClosing: (channel) => this.#closingChannels.delete(channel),
      fail: (message, cause) => this.#terminate("stream", "protocol_error", message, cause),
    });
  }

  #handlePayload(payload: Buffer): void {
    if (this.#state !== "open") return;
    this.#heartbeat.touch();
    const message = parseJsonRpcMessage(payload);
    if (message.kind === "notification") {
      this.#dispatchNotification(message.method, message.params);
      this.#events.handleControlNotification(message.method, message.params);
      return;
    }

    if (this.#calls.handleReply(message)) return;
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
  }

  #dispatchNotification(method: string, params: unknown, channel?: number): void {
    const notification: CoreSessionNotification = {
      method,
      params,
      generation: this.generation,
      ...(channel !== undefined && { channel }),
    };
    for (const listener of this.#notificationListeners) {
      listener(notification);
    }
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
    this.#heartbeat.close();
    terminateSession(
      {
        socket: this.#socket,
        isClosed: () => this.#state === "closed",
        markClosed: () => {
          this.#state = "closed";
        },
        failCalls: (errorStage, errorCode, errorMessage, errorCause) =>
          this.#calls.failAll(errorStage, errorCode, errorMessage, errorCause),
        closeChannels: (error) => this.#events.closeAll(error),
        closeAttachments: (error) => this.#attachments.closeAll(error),
        clearChannelState: () => {
          this.#closingChannels.clear();
          this.#abortedChannelRpcs.clear();
        },
        closeListeners: () => {
          for (const listener of this.#closeListeners) {
            listener(
              new CoreSessionError(stage, code, { message, ...(cause !== undefined && { cause }) }),
            );
          }
          this.#closeListeners.clear();
          this.#notificationListeners.clear();
          this.#heartbeatListeners.clear();
          this.#creditListeners.clear();
        },
        resolveClosed: (error) => this.#resolveClosed(error),
      },
      stage,
      code,
      message,
      cause,
    );
  }
}
