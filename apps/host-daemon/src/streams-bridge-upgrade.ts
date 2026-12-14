import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import { WebSocketServer, type WebSocket } from "ws";

import {
  CLI_TERMINAL_ATTACH_PATH,
  nativeCallerSchema,
  type NativeCaller,
} from "./native-caller.ts";
import type { StreamChannelRegistration } from "./stream-socket.ts";
import { acceptWebSocket, refuseUpgrade, upgradeRefusal } from "./websocket-server.ts";
import type { WorkbenchAccess } from "./workbench.ts";

export interface StreamAdmission {
  readonly channel: StreamChannelRegistration;
  readonly access: WorkbenchAccess;
  readonly maxMessageBytes: number;
  closeBridge?: () => void;
}

export interface BridgeUpgradeOptions<Generation> {
  /** Terminal attach procedure exposed to the Workbench, when enabled. */
  readonly ownerAttach: ((peer: WebSocket, caller: NativeCaller) => void) | undefined;
  /** Resolve the active Streams generation solicited by a bridge request. */
  resolve(request: IncomingMessage): Generation | undefined;
  /** Stream admissions awaiting their owner WebSocket upgrade. */
  readonly pending: Map<string, StreamAdmission>;
  readonly attaches: WebSocketServer;
  /** Register a socket closer owned by this generation. */
  addSocket(generation: Generation, close: () => void): void;
  /** Unregister a closed socket. */
  removeSocket(generation: Generation, close: () => void): void;
}

/**
 * Upgrade handler for the Streams worker bridge: Workbench terminal attaches and listener
 * reconnections to pending stream admissions.
 */
export function createBridgeUpgradeHandler<Generation>(
  options: BridgeUpgradeOptions<Generation>,
): (request: IncomingMessage, socket: Duplex, head: Buffer) => void {
  return function bridgeUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (request.url === CLI_TERMINAL_ATTACH_PATH && options.ownerAttach) {
      const generation = options.resolve(request);
      if (!generation) return refuseUpgrade(socket, 403, "stream_unavailable");
      let caller: NativeCaller;
      try {
        const encoded = request.headers["x-native-caller"];
        if (typeof encoded !== "string" || encoded.length > 256) throw new Error();
        caller = nativeCallerSchema.parse(
          JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")),
        );
      } catch {
        return refuseUpgrade(socket, 400, "invalid_upgrade");
      }
      options.attaches.handleUpgrade(request, socket, head, (peer) => {
        const close = () => peer.terminate();
        options.addSocket(generation, close);
        peer.once("close", () => options.removeSocket(generation, close));
        options.ownerAttach?.(peer, caller);
      });
      return;
    }
    const id = request.url?.slice(1) ?? "";
    const admission = options.pending.get(id);
    if (!admission || upgradeRefusal(request))
      return refuseUpgrade(socket, 403, "stream_unavailable");
    options.pending.delete(id);
    const { channel, access, maxMessageBytes } = admission;
    if (!access.active()) return refuseUpgrade(socket, 401, "session_required");
    acceptWebSocket(
      request,
      socket,
      head,
      channel.route.protocol,
      maxMessageBytes,
      (connection) => {
        const handlers = channel.open(access, connection);
        let open = true;
        const close = () => {
          if (!open) return;
          open = false;
          handlers.close();
        };
        admission.closeBridge = () => {
          close();
          socket.destroy();
        };
        return { ...handlers, close };
      },
    );
  };
}
