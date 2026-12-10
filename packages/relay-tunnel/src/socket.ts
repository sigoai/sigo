import { MAX_TUNNEL_FRAME, TUNNEL_TIMEOUT_MS } from "./limits.ts";

const MAX_PENDING_BYTES = 8 * 1024 * 1024;

export class TunnelSocket {
  private readonly frames: ArrayBuffer[] = [];
  private pendingBytes = 0;
  private pendingByteLimit = MAX_PENDING_BYTES;
  private wake: (() => void) | undefined;
  private closed = false;
  private readonly socket: WebSocket;

  constructor(socket: WebSocket, signal: AbortSignal) {
    this.socket = socket;
    socket.binaryType = "arraybuffer";
    const close = () => this.close();
    signal.addEventListener("abort", close, { once: true });
    socket.addEventListener("error", close, { once: true });
    socket.addEventListener(
      "close",
      () => {
        signal.removeEventListener("abort", close);
        this.closed = true;
        this.wake?.();
      },
      { once: true },
    );
    socket.addEventListener("message", ({ data }) => {
      if (
        !(data instanceof ArrayBuffer) ||
        data.byteLength === 0 ||
        data.byteLength > MAX_TUNNEL_FRAME ||
        this.pendingBytes + data.byteLength > this.pendingByteLimit
      ) {
        this.close();
        return;
      }
      this.frames.push(data);
      this.pendingBytes += data.byteLength;
      this.wake?.();
    });
    if (signal.aborted) this.close();
  }

  /** After identifying a chunk-acknowledged upload, cap unprocessed uplink ciphertext to a single-frame budget. */
  limitPendingBytes(bytes: number): void {
    this.pendingByteLimit = bytes;
    if (this.pendingBytes > bytes) throw new Error("Too much pending relay data.");
  }

  async read(signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- frames and closed are modified by socket event callbacks during await.
    while (!this.frames.length && !this.closed && !signal?.aborted) {
      let resume: (() => void) | undefined;
      await new Promise<void>((resolve) => {
        resume = () => resolve();
        this.wake = resume;
        signal?.addEventListener("abort", resume, { once: true });
      });
      if (resume) signal?.removeEventListener("abort", resume);
      this.wake = undefined;
    }
    signal?.throwIfAborted();
    const frame = this.frames.shift();
    if (!frame) throw new Error("The relay connection closed.");
    this.pendingBytes -= frame.byteLength;
    return new Uint8Array(frame);
  }

  async send(
    frame: Uint8Array<ArrayBuffer>,
    signal: AbortSignal,
    beforeSend?: () => void,
  ): Promise<void> {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(TUNNEL_TIMEOUT_MS)]);
    while (socketBufferedAmount(this.socket) > MAX_TUNNEL_FRAME && !this.closed) {
      timeout.throwIfAborted();
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
    timeout.throwIfAborted();
    if (this.socket.readyState !== WebSocket.OPEN) throw new Error("The relay connection closed.");
    beforeSend?.();
    this.socket.send(frame);
  }

  close(): void {
    this.closed = true;
    if (this.socket.readyState < WebSocket.CLOSING) this.socket.close();
    this.wake?.();
  }
}

function socketBufferedAmount(socket: WebSocket): number {
  return "bufferedAmount" in socket && typeof socket.bufferedAmount === "number"
    ? socket.bufferedAmount
    : 0;
}

export function waitForTunnel(socket: WebSocket, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const listening = new AbortController();
    function cleanup() {
      listening.abort();
      signal.removeEventListener("abort", fail);
    }
    function fail() {
      cleanup();
      reject(signal.reason ?? new Error("Could not open the relay connection."));
    }
    if (signal.aborted) return fail();
    signal.addEventListener("abort", fail, { once: true });
    socket.addEventListener("close", fail, { signal: listening.signal });
    socket.addEventListener("error", fail, { signal: listening.signal });
    socket.addEventListener(
      "open",
      () => {
        cleanup();
        resolve();
      },
      { signal: listening.signal },
    );
  });
}
