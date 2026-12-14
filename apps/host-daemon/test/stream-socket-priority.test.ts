import type { Stream } from "@sigo/secure-channel";
import {
  TERMINAL_RECORDS_CONTENT_TYPE,
  TERMINAL_RECORDS_PATH,
  TERMINAL_RECORDS_PROTOCOL,
} from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import type { OwnerCaller } from "../src/api-context.ts";
import { handleChannelUpgrade, type StreamChannelRegistration } from "../src/stream-socket.ts";
import type { BinaryWebSocket } from "../src/websocket-server.ts";

interface SentItem {
  readonly payload: Uint8Array;
  readonly background: boolean;
  release(): void;
}

function createControlledStream() {
  const controller = new AbortController();
  const sent: SentItem[] = [];
  let closed = false;
  let endMessages!: () => void;
  const messagesDone = new Promise<void>((resolve) => {
    endMessages = resolve;
  });

  const stream: Stream = {
    id: 1,
    options: { priority: "interactive-terminal", compressible: false },
    finished: Promise.resolve(),
    signal: controller.signal,
    messages: {
      [Symbol.asyncIterator]() {
        let yielded = false;
        return {
          async next() {
            if (yielded) return { done: true, value: undefined };
            yielded = true;
            await messagesDone;
            return { done: true, value: undefined };
          },
        };
      },
    },
    send(bytes, backgroundTerminal = false) {
      return new Promise<void>((resolve) => {
        sent.push({
          payload: Uint8Array.from(bytes),
          background: backgroundTerminal,
          release: resolve,
        });
      });
    },
    close() {
      closed = true;
    },
    reset() {
      controller.abort();
    },
  };

  return {
    stream,
    sent,
    finishInbound: () => endMessages(),
    isClosed: () => closed,
  };
}

function createOwnerCaller(): OwnerCaller {
  return {
    kind: "owner",
    session: "local:test",
    active: () => true,
  };
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function decodeText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

async function flushMicrotasks(rounds = 8) {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve();
}

describe("Secure channel terminal stream priority scheduling (SIGO-769)", () => {
  test("urgent frames jump ahead of queued background bulk frames while ordering barriers stay behind them", async () => {
    const controlled = createControlledStream();
    let capturedSocket: BinaryWebSocket | undefined;
    const channel: StreamChannelRegistration = {
      route: {
        path: TERMINAL_RECORDS_PATH,
        protocol: TERMINAL_RECORDS_PROTOCOL,
        contentType: TERMINAL_RECORDS_CONTENT_TYPE,
        maxMessageBytes: 1024 * 1024,
      },
      authorize: () => undefined,
      open(_access, socket) {
        capturedSocket = socket;
        return { message: () => {}, close: () => {} };
      },
    };

    const upgrade = handleChannelUpgrade(
      TERMINAL_RECORDS_PATH,
      controlled.stream,
      createOwnerCaller(),
      [channel],
      { watchCore: () => () => {} },
    );

    await flushMicrotasks();
    // Release the HTTP 200 head frame sent by ChannelResponse.writeHead.
    expect(controlled.sent).toHaveLength(1);
    controlled.sent[0]!.release();
    await flushMicrotasks();

    if (!capturedSocket) throw new Error("Expected terminal socket to open.");
    // Frame 1 is in flight on the stop-and-wait MuxStream.
    const chargeFirstBg = capturedSocket.send(utf8("bg-1"), "background");
    // A single in-flight background frame must charge >= 64 KiB so TerminalOutputScheduler does not stack bulk frames.
    expect(chargeFirstBg).toBeGreaterThanOrEqual(64 * 1024);

    // Queue another background flood frame, then an urgent input_receipt, then an ordered barrier (e.g. size/unmounted).
    capturedSocket.send(utf8("bg-2"), "background");
    capturedSocket.send(utf8("urgent-receipt"), "urgent");
    capturedSocket.send(utf8("barrier-size"), "barrier");
    await flushMicrotasks();

    // Only head (index 0) and bg-1 (index 1) have been sent so far.
    expect(controlled.sent).toHaveLength(2);
    expect(decodeText(controlled.sent[1]!.payload)).toBe("bg-1");
    expect(controlled.sent[1]!.background).toBe(true);

    // Releasing bg-1 must transmit urgent-receipt BEFORE bg-2!
    controlled.sent[1]!.release();
    await flushMicrotasks();
    expect(controlled.sent).toHaveLength(3);
    expect(decodeText(controlled.sent[2]!.payload)).toBe("urgent-receipt");
    expect(controlled.sent[2]!.background).toBe(false);

    // Next, bg-2 must be sent BEFORE barrier-size (preserving output -> size/unmounted order!).
    controlled.sent[2]!.release();
    await flushMicrotasks();
    expect(controlled.sent).toHaveLength(4);
    expect(decodeText(controlled.sent[3]!.payload)).toBe("bg-2");
    expect(controlled.sent[3]!.background).toBe(true);

    controlled.sent[3]!.release();
    await flushMicrotasks();
    expect(controlled.sent).toHaveLength(5);
    expect(decodeText(controlled.sent[4]!.payload)).toBe("barrier-size");
    expect(controlled.sent[4]!.background).toBe(false);

    controlled.sent[4]!.release();
    controlled.finishInbound();
    await upgrade;
    expect(controlled.isClosed()).toBe(true);
  });

  test("overflow and abnormal close fail the stream and resolve drain waiters cleanly", async () => {
    const controlled = createControlledStream();
    let capturedSocket: BinaryWebSocket | undefined;
    const channel: StreamChannelRegistration = {
      route: {
        path: TERMINAL_RECORDS_PATH,
        protocol: TERMINAL_RECORDS_PROTOCOL,
        contentType: TERMINAL_RECORDS_CONTENT_TYPE,
        maxMessageBytes: 16,
      },
      authorize: () => undefined,
      open(_access, socket) {
        capturedSocket = socket;
        return { message: () => {}, close: () => {} };
      },
    };

    const upgrade = handleChannelUpgrade(
      TERMINAL_RECORDS_PATH,
      controlled.stream,
      createOwnerCaller(),
      [channel],
      { watchCore: () => () => {} },
    );

    await flushMicrotasks();
    controlled.sent[0]!.release();
    await flushMicrotasks();

    if (!capturedSocket) throw new Error("Expected terminal socket to open.");
    capturedSocket.send(utf8("bg-1"), "background");
    const waitingDrain = capturedSocket.drained();
    // Oversized frame triggers failStream(), resetting the stream and resolving waiters.
    expect(capturedSocket.send(new Uint8Array(32), "urgent")).toBe(0);
    expect(capturedSocket.closed).toBe(true);
    await expect(waitingDrain).resolves.toBeUndefined();
    expect(controlled.stream.signal.aborted).toBe(true);

    controlled.sent[1]!.release();
    controlled.finishInbound();
    await upgrade;
  });
});
