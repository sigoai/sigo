import type { Stream } from "@sigo/secure-channel";

import type { BinarySendMode, BinaryWebSocket } from "./websocket-server.ts";

interface QueuedFrame {
  readonly frame: Uint8Array<ArrayBuffer>;
  readonly background: boolean;
}

export interface ChannelSocketPumpOptions {
  readonly stream: Stream;
  readonly lifetime: AbortSignal;
  readonly headSent: Promise<void>;
  readonly terminal: boolean;
  readonly maxMessageBytes: number;
  readonly maxPendingBytes: number;
  readonly maxPendingFrames: number;
}

/**
 * Dual-queue priority socket pump over a Secure channel mux stream.
 * Urgent terminal frames (control, input_receipt, focused echo) jump ahead of queued background bulk
 * output, while ordering barriers (`size`, `unmounted`, `end`) drain earlier background output first.
 */
export function createChannelSocket(options: ChannelSocketPumpOptions): BinaryWebSocket {
  const { stream, lifetime, terminal, maxMessageBytes, maxPendingBytes, maxPendingFrames } =
    options;
  const urgentQueue: QueuedFrame[] = [];
  const backgroundQueue: QueuedFrame[] = [];
  const drainWaiters: (() => void)[] = [];
  let pendingBytes = 0;
  let pendingFrames = 0;
  let pendingBackgroundFrames = 0;
  let headReady = false;
  let pumping = false;
  let closing = false;
  let closeCode: number | undefined;
  let failed = false;

  function resolveDrainWaiters(): void {
    for (const resolve of drainWaiters.splice(0)) resolve();
  }

  function failStream(): void {
    failed = true;
    urgentQueue.length = 0;
    backgroundQueue.length = 0;
    pendingBytes = 0;
    pendingFrames = 0;
    pendingBackgroundFrames = 0;
    stream.reset();
    resolveDrainWaiters();
  }

  function isIdle(): boolean {
    return headReady && !pumping && urgentQueue.length === 0 && backgroundQueue.length === 0;
  }

  function finishDrainIfIdle(): void {
    if (!isIdle()) return;
    resolveDrainWaiters();
    if (closing && !failed && closeCode === 1000) stream.close();
  }

  async function pumpQueuedFrames(): Promise<void> {
    try {
      for (;;) {
        if (failed) break;
        // Always transmit urgent terminal frames (input_receipt, control, focused echo) ahead of queued background bulk output.
        const next = urgentQueue.shift() ?? backgroundQueue.shift();
        if (!next) break;
        try {
          await stream.send(next.frame, next.background);
        } finally {
          pendingBytes = Math.max(0, pendingBytes - next.frame.length);
          pendingFrames = Math.max(0, pendingFrames - 1);
          if (next.background) pendingBackgroundFrames = Math.max(0, pendingBackgroundFrames - 1);
        }
      }
    } catch {
      failStream();
    } finally {
      pumping = false;
      finishDrainIfIdle();
    }
  }

  function kickPump(): void {
    if (!headReady || pumping || failed) return;
    if (urgentQueue.length === 0 && backgroundQueue.length === 0) {
      finishDrainIfIdle();
      return;
    }
    pumping = true;
    void pumpQueuedFrames();
  }

  void options.headSent.then(
    () => {
      headReady = true;
      kickPump();
    },
    () => {
      failStream();
    },
  );

  const socket: BinaryWebSocket = {
    get closed() {
      return closing || failed || lifetime.aborted;
    },
    send(bytes: Uint8Array, mode: BinarySendMode = "urgent") {
      if (socket.closed) return 0;
      if (
        bytes.length > maxMessageBytes ||
        pendingBytes + bytes.length > maxPendingBytes ||
        pendingFrames >= maxPendingFrames
      ) {
        failStream();
        return 0;
      }
      const isBackground = terminal && mode === "background";
      const isBarrier = terminal && mode === "barrier";
      pendingBytes += bytes.length;
      pendingFrames++;
      if (isBackground) pendingBackgroundFrames++;
      const entry: QueuedFrame = { frame: Uint8Array.from(bytes), background: isBackground };
      if (isBackground) {
        backgroundQueue.push(entry);
      } else {
        // Ordering barriers (`size`, `unmounted`, `end`) drain already-queued background output ahead of themselves.
        if (isBarrier && backgroundQueue.length > 0) {
          urgentQueue.push(...backgroundQueue.splice(0));
        }
        urgentQueue.push(entry);
      }
      kickPump();
      // Each mux message needs a consumption receipt. Charge one in-flight background bulk frame at 64 KiB
      // so the terminal scheduler keeps at most one bulk message queued behind stop-and-wait flow control.
      return terminal
        ? Math.max(pendingBytes, pendingBackgroundFrames * 64 * 1024, pendingFrames * 16 * 1024)
        : pendingBytes;
    },
    drained() {
      if (failed || isIdle()) return Promise.resolve();
      return new Promise<void>((resolve) => drainWaiters.push(resolve));
    },
    close(code) {
      if (closing) return;
      closing = true;
      closeCode = code;
      if (code !== 1000) failStream();
      else finishDrainIfIdle();
    },
  };

  return socket;
}
