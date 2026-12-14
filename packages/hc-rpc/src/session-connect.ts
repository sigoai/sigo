// Socket connection and handshake setup for `CoreRpcSession.connect` (session.ts).
import type { Socket } from "node:net";

import { CoreIdentityChangedError } from "./errors.ts";
import { connectSocket, performHandshake } from "./session-handshake.ts";
import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_HANDSHAKE_TIMEOUT_MS,
  DEFAULT_MAX_IN_FLIGHT,
  DEFAULT_PROBE_TIMEOUT_MS,
  DEFAULT_RPC_TIMEOUT_MS,
  type CoreRpcSessionOptions,
  type CoreSessionCloseListener,
  type CoreSessionCreditListener,
  type CoreSessionHeartbeatListener,
  type CoreSessionNotificationListener,
} from "./session-types.ts";

export interface CoreSessionInit {
  readonly path: string;
  readonly socket: Socket;
  readonly coreId: string;
  readonly coreName: string | null;
  readonly sizeControl: boolean;
  readonly framed: boolean;
  readonly generation: number;
  readonly remainder: Buffer;
  readonly defaultRpcTimeoutMs: number;
  readonly idleHeartbeatMs?: number;
  readonly probeTimeoutMs: number;
  readonly maxInFlight: number;
  readonly onNotification?: CoreSessionNotificationListener;
  readonly onHeartbeat?: CoreSessionHeartbeatListener;
  readonly onCredit?: CoreSessionCreditListener;
  readonly onClose?: CoreSessionCloseListener;
}

/** Connect, run the hello handshake, and verify the expected core identity. */
export async function openCoreSessionInit(
  path: string,
  options: CoreRpcSessionOptions = {},
): Promise<CoreSessionInit> {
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
    return {
      path,
      socket,
      coreId: identity.id,
      coreName: identity.name,
      sizeControl: identity.sizeControl,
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
    };
  } catch (error) {
    socket.destroy();
    throw error;
  }
}
