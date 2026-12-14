// Connection, hello handshake, and independent liveness probe for core RPC sessions.
import { createConnection, type Socket } from "node:net";

import { CoreIdentityChangedError, CoreSessionError, type CoreSessionErrorCode } from "./errors.ts";
import {
  MAX_MESSAGE_BYTES,
  encodeJsonRpcRequest,
  parseHandshakeResult,
  parseJsonRpcMessage,
} from "./framing.ts";
import { DEFAULT_PROBE_TIMEOUT_MS } from "./session-types.ts";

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

export function connectSocket(
  path: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Socket> {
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

export function performHandshake(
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
