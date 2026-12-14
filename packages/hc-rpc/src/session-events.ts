// Logical `events.subscribe` channels multiplexed over a control session (session.ts).
import { CoreProtocolError, CoreSessionError } from "./errors.ts";
import { FRAME_KIND, JsonLines, parseJsonRpcMessage } from "./framing.ts";
import type {
  ActiveEventChannel,
  CoreEventNotification,
  CoreEventSubscribeOptions,
  CoreEventSubscription,
  CoreRpcCallOptions,
} from "./session-types.ts";
import { DEFAULT_MAX_BUFFERED_EVENTS } from "./session-types.ts";

/** Session operations an event subscription needs without reaching into its private state. */
export interface EventChannelIo {
  readonly generation: number;
  readonly framed: boolean;
  isOpen(): boolean;
  canWrite(): boolean;
  writeFrame(channel: number, kind: number, payload: Buffer): boolean;
  addClosing(channel: number): void;
  hasClosing(channel: number): boolean;
  deleteClosing(channel: number): void;
  call(
    method: string,
    params: object,
    options: CoreRpcCallOptions,
    onResultSync?: (result: unknown) => void,
    ownsAllocatedChannel?: boolean,
  ): Promise<unknown>;
  notification(method: string, params: unknown, channel?: number): void;
  credit(channel: number, bytes: number): void;
}

/** Owns framed event channels and their per-subscription lifecycle (idle timeout, buffering, closure). */
export class EventSubscriptions {
  readonly #io: EventChannelIo;
  readonly #channels = new Map<number, ActiveEventChannel>();

  constructor(io: EventChannelIo) {
    this.#io = io;
  }

  handles(channel: number): boolean {
    return this.#channels.has(channel);
  }

  /** Route one framed message on an event channel; returns false when the channel is not an event subscription. */
  handleFrame(
    channel: number,
    kind: number,
    payload: Buffer,
    closeKind: number,
    creditKind: number,
  ): boolean {
    const eventChannel = this.#channels.get(channel);
    if (!eventChannel) return false;
    if (kind === 0) eventChannel.handlePayload(payload);
    else if (kind === closeKind) {
      eventChannel.closeInternal(
        new CoreSessionError("stream", "closed", {
          method: "events.subscribe",
          message: "Core closed event subscription channel.",
        }),
        false,
      );
    } else if (kind === creditKind) {
      if (payload.length !== 4) {
        eventChannel.closeInternal(
          new CoreSessionError("stream", "protocol_error", {
            method: "events.subscribe",
            message: `Invalid CREDIT frame length ${payload.length} on event channel ${channel}.`,
          }),
          true,
        );
      } else {
        this.#io.credit(channel, payload.readUInt32LE(0));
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
    return true;
  }

  /** Channel 0 notification that may target a plain (non-framed) event subscription. */
  handleControlNotification(method: string, params: unknown): void {
    this.#channels.get(0)?.handleNotification(method, params);
  }

  closeAll(error: CoreSessionError): void {
    for (const channel of this.#channels.values()) channel.closeInternal(error, false);
    this.#channels.clear();
  }

  async subscribe(options: CoreEventSubscribeOptions = {}): Promise<CoreEventSubscription> {
    const io = this.#io;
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
          const parsed = parseCoreEventNotification(method, rawParams, io.generation);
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
            io.notification(
              message.method,
              message.params,
              active.channel !== null ? active.channel : undefined,
            );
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
        if (mapKey !== undefined && this.#channels.get(mapKey) === active) {
          this.#channels.delete(mapKey);
        }
        if (
          sendWireClose &&
          io.framed &&
          active.channel !== null &&
          active.channel > 0 &&
          io.isOpen() &&
          io.canWrite()
        ) {
          try {
            if (io.writeFrame(active.channel, FRAME_KIND.CLOSE, Buffer.alloc(0))) {
              io.addClosing(active.channel);
            }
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

    await io.call(
      "events.subscribe",
      params,
      callOptions,
      (result) => {
        const parsed = parseSubscribeReply(result);
        initial = { seq: parsed.seq, terminals: parsed.terminals };
        active.channel = parsed.channel;
        mapKey = parsed.channel ?? 0;
        if (parsed.channel !== null) {
          io.deleteClosing(parsed.channel);
        }
        const previous = this.#channels.get(mapKey);
        if (previous && previous !== active) {
          previous.closeInternal(
            new CoreSessionError("stream", "closed", {
              method: "events.subscribe",
              message: "Superseded by a newer event subscription.",
            }),
            false,
          );
        }
        this.#channels.set(mapKey, active);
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
      generation: io.generation,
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
