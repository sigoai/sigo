// RPC dispatch, in-flight limits, and reply settlement for a framed core session (session.ts).
import {
  CoreRpcError,
  CoreSessionError,
  type CoreSessionErrorCode,
  type CoreSessionErrorStage,
} from "./errors.ts";
import type { JsonRpcIncoming } from "./framing.ts";
import { encodeFrame, encodeJsonRpcRequest, FRAME_KIND } from "./framing.ts";
import {
  detachPendingRpc,
  type CoreRpcCallOptions,
  type PendingRpc,
  type QueuedRpc,
} from "./session-types.ts";

export interface RpcCallIo {
  readonly framed: boolean;
  readonly maxInFlight: number;
  readonly defaultRpcTimeoutMs: number;
  isOpen(): boolean;
  canWrite(): boolean;
  write(data: Buffer): boolean;
  onceDrain(callback: () => void): void;
  probe(): void;
  heartbeatPaused(): boolean;
  heartbeatLastActivity(): number;
  /** Remember a channel-allocating RPC whose reply may still arrive after timeout or abort. */
  markAbortedChannelRpc(id: number): void;
}

/** Tracks dispatched and queued RPCs; settles replies without touching channel routing. */
export class RpcCalls {
  readonly #io: RpcCallIo;
  readonly #pending = new Map<number, PendingRpc>();
  readonly #queue: QueuedRpc[] = [];
  #nextId = 2;
  #waitingDrain = false;

  constructor(io: RpcCallIo) {
    this.#io = io;
  }

  get pendingCount(): number {
    return this.#pending.size;
  }

  get queuedCount(): number {
    return this.#queue.length;
  }

  call(
    method: string,
    params: object = {},
    options: CoreRpcCallOptions = {},
    onResultSync?: (result: unknown) => void,
    ownsAllocatedChannel = false,
  ): Promise<unknown> {
    const io = this.#io;
    if (!io.isOpen() || !io.canWrite()) {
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
    const timeoutMs = options.timeoutMs ?? io.defaultRpcTimeoutMs;
    const write = options.write ?? false;

    return new Promise<unknown>((resolve, reject) => {
      const removeCall = (): { entry: PendingRpc; dispatched: boolean } | undefined => {
        const pendingEntry = this.#pending.get(id);
        if (pendingEntry) {
          this.#pending.delete(id);
          detachPendingRpc(pendingEntry);
          return { entry: pendingEntry, dispatched: true };
        }
        const queuedIndex = this.#queue.findIndex((item) => item.id === id);
        if (queuedIndex >= 0) {
          const [queuedEntry] = this.#queue.splice(queuedIndex, 1);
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
        if (removed.dispatched && ownsAllocatedChannel && io.framed && io.isOpen()) {
          this.#io.markAbortedChannelRpc(id);
        }
        removed.entry.reject(
          new CoreSessionError("rpc", "timeout", {
            method,
            durationMs: Date.now() - startedAt,
            outcomeUnknown: removed.dispatched && write,
          }),
        );
        if (removed.dispatched) this.#flush();
        // On a persistent session with heartbeat monitoring enabled, if a single RPC times out with no other session activity during that window, trigger an independent active probe in the background:
        // if another reply arrived or the probe passes immediately, the session stays open; if core is frozen, disconnect is detected promptly.
        if (
          removed.dispatched &&
          io.isOpen() &&
          !io.heartbeatPaused() &&
          io.heartbeatLastActivity() <= startedAt
        ) {
          io.probe();
        }
      }, timeoutMs);

      const onAbort = options.signal
        ? () => {
            const removed = removeCall();
            if (!removed) return;
            if (removed.dispatched && ownsAllocatedChannel && io.framed && io.isOpen()) {
              this.#io.markAbortedChannelRpc(id);
            }
            removed.entry.reject(
              new CoreSessionError("rpc", "aborted", {
                method,
                durationMs: Date.now() - startedAt,
                outcomeUnknown: removed.dispatched && write,
                cause: options.signal?.reason,
              }),
            );
            if (removed.dispatched) this.#flush();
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

      if (this.#waitingDrain || this.#pending.size >= io.maxInFlight) {
        this.#queue.push(queued);
        return;
      }

      this.#dispatch(queued);
    });
  }

  /** Settle a reply or error for `id`; returns whether a pending call consumed it. */
  handleReply(message: JsonRpcIncoming): boolean {
    if (message.kind === "notification") return false;
    const entry = this.#pending.get(message.id);
    if (!entry) return false;
    this.#pending.delete(message.id);
    clearTimeout(entry.timer);
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener("abort", entry.onAbort);
    }
    this.#flush();
    if (message.kind === "error") {
      entry.reject(
        new CoreRpcError(message.error.kind, {
          ...(message.error.rpcCode !== undefined && { rpcCode: message.error.rpcCode }),
          method: entry.method,
          message: message.error.message,
        }),
      );
      return true;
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
        return true;
      }
    }
    entry.resolve(message.result);
    return true;
  }

  /** Reject every dispatched and queued call when the session terminates. */
  failAll(
    stage: CoreSessionErrorStage,
    code: CoreSessionErrorCode,
    message: string,
    cause?: unknown,
  ): void {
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

    for (const entry of this.#queue.splice(0)) {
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
    this.#waitingDrain = false;
  }

  #dispatch(queued: QueuedRpc): void {
    this.#pending.set(queued.id, queued);
    const payload = Buffer.from(encodeJsonRpcRequest(queued.id, queued.method, queued.params));
    const wire = this.#io.framed
      ? encodeFrame(0, FRAME_KIND.DATA, payload)
      : Buffer.concat([payload, Buffer.from("\n")]);
    try {
      const ok = this.#io.write(wire);
      if (!ok && !this.#waitingDrain && this.#io.isOpen()) {
        this.#waitingDrain = true;
        this.#io.onceDrain(() => {
          this.#waitingDrain = false;
          this.#flush();
        });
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
      this.#flush();
    }
  }

  #flush(): void {
    while (
      this.#io.isOpen() &&
      !this.#waitingDrain &&
      this.#pending.size < this.#io.maxInFlight &&
      this.#queue.length > 0
    ) {
      const next = this.#queue.shift();
      if (!next) break;
      this.#dispatch(next);
    }
  }
}
