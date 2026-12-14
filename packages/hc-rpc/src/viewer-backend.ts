// Terminal attach backends: a multiplexed stream session or a dedicated core connection.
import { createConnection } from "node:net";

import { CoreProtocolError, CoreRpcError } from "./errors.ts";
import { CoreReader, FRAME_KIND, encodeFrame, encodeJsonRpcRequest, readReply } from "./framing.ts";
import { RPC_TIMEOUT_MS, helloFramed } from "./handshake.ts";
import type { CoreRpcSession } from "./session.ts";
import type { Grid, SendViewerCommand } from "./viewer.ts";

const { DATA, CLOSE } = FRAME_KIND;

export interface ActiveViewerSpec {
  readonly grid: Grid;
  readonly onReady: (send: SendViewerCommand) => void;
}

interface ViewerBackend {
  readonly terminal: Record<string, unknown>;
  readonly resizeNotifications: boolean;
  readonly automaticInput: boolean;
  isOpen(): boolean;
  nextFrame(): Promise<{ readonly kind: number; readonly data: Buffer } | undefined>;
  writeFrame(kind: number, payload: Buffer, checkBackpressure?: boolean): boolean;
  onInitialTimeout(): void;
  didInitialTimeout(): boolean;
  close(): void;
}

function isUnavailableAttachError(error: unknown): boolean {
  return (
    error instanceof CoreRpcError &&
    (error.kind === "not_found" || error.kind === "finished" || error.kind === "unavailable")
  );
}

export async function openMultiplexedViewerBackend(options: {
  readonly coreId: string;
  readonly address: string;
  readonly signal: AbortSignal;
  readonly streamSession: CoreRpcSession;
  readonly active?: ActiveViewerSpec;
  readonly history?: number;
}): Promise<ViewerBackend | undefined> {
  const { coreId, address, signal, streamSession, active, history } = options;
  if (streamSession.coreId !== coreId) return undefined;
  let attached: Awaited<ReturnType<CoreRpcSession["attachTerminal"]>>;
  try {
    attached = await streamSession.attachTerminal({
      address,
      ...(active?.grid ?? { cols: 80, rows: 24 }),
      observe: !active,
      resizeNotifications: !active,
      ...(history !== undefined && history > 0 && { history }),
      timeoutMs: RPC_TIMEOUT_MS,
      signal,
    });
  } catch (error) {
    if (isUnavailableAttachError(error)) return undefined;
    throw error;
  }

  let initialTimedOut = false;
  return {
    terminal: attached.terminal,
    resizeNotifications: attached.resizeNotifications,
    automaticInput: attached.automaticInput,
    isOpen: () => attached.state === "open",
    nextFrame: () => attached.nextFrame(),
    writeFrame: (kind, payload, checkBackpressure) =>
      attached.writeFrame(
        kind,
        payload,
        checkBackpressure ? { checkBackpressure: true } : undefined,
      ),
    onInitialTimeout: () => {
      initialTimedOut = true;
      attached.close();
    },
    didInitialTimeout: () => initialTimedOut,
    close: () => attached.close(),
  };
}

export async function openDedicatedViewerBackend(options: {
  readonly path: string;
  readonly coreId: string;
  readonly address: string;
  readonly signal: AbortSignal;
  readonly active?: ActiveViewerSpec;
  readonly history?: number;
}): Promise<ViewerBackend | undefined> {
  const { path, coreId, address, signal, active, history } = options;
  const socket = createConnection({ path, signal });
  const reader = new CoreReader(socket);
  const attachTimeout = setTimeout(
    () => socket.destroy(new CoreProtocolError("Core attach timed out.")),
    RPC_TIMEOUT_MS,
  );
  try {
    // Verify identity on the same connection used for attach so a swapped socket after directory lookup is rejected.
    if ((await helloFramed(socket, reader)) !== coreId) {
      socket.destroy();
      return undefined;
    }
    socket.write(
      encodeFrame(
        0,
        DATA,
        Buffer.from(
          encodeJsonRpcRequest(2, "terminal.attach", {
            terminal: address,
            ...(active?.grid ?? { cols: 80, rows: 24 }),
            observe: !active,
            resize_notifications: !active,
            ...(history !== undefined && history > 0 && { history }),
          }),
        ),
      ),
    );
    const reply = await reader.frame();
    if (!reply || reply.channel !== 0 || reply.kind !== DATA) {
      throw new CoreProtocolError("Missing core attach reply.");
    }
    let result: unknown;
    try {
      result = readReply(reply.data, 2);
    } catch (error) {
      if (isUnavailableAttachError(error)) {
        socket.destroy();
        return undefined;
      }
      throw error;
    }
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
    const channel = result.channel;
    return {
      terminal: { ...result.terminal },
      resizeNotifications: "resize_notifications" in result && result.resize_notifications === true,
      automaticInput: "automatic_input" in result && result.automatic_input === true,
      isOpen: () => !socket.destroyed && socket.writable,
      async nextFrame() {
        const message = await reader.frame();
        if (!message) return undefined;
        if (message.channel !== channel) throw new CoreProtocolError("Unexpected core channel.");
        if (message.kind === CLOSE) return undefined;
        return { kind: message.kind, data: message.data };
      },
      writeFrame(kind, payload, checkBackpressure) {
        if (socket.destroyed || !socket.writable) return false;
        if (checkBackpressure && socket.writableLength > 65536) return false;
        socket.write(encodeFrame(channel, kind, payload));
        return true;
      },
      onInitialTimeout: () => {
        socket.destroy(new CoreProtocolError("Core attach timed out."));
      },
      didInitialTimeout: () => false,
      close: () => socket.destroy(),
    };
  } catch (error) {
    socket.destroy();
    throw error;
  } finally {
    clearTimeout(attachTimeout);
  }
}
