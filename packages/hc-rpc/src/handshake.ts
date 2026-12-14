// Framed hello handshake shared by file transfer and terminal viewer connections.
import type { Socket } from "node:net";

import { CoreProtocolError } from "./errors.ts";
import {
  type CoreReader,
  encodeJsonRpcRequest,
  parseHandshakeResult,
  readReply,
} from "./framing.ts";

export const RPC_TIMEOUT_MS = 3000;

/** Send the framed hello request and return the verified core handshake identity. */
export async function helloFramed(
  socket: Socket,
  reader: CoreReader,
): Promise<ReturnType<typeof parseHandshakeResult>> {
  socket.write(encodeJsonRpcRequest(1, "hello", { generation: 1, framed: true }) + "\n");
  const identity = parseHandshakeResult(readReply(await reader.line(), 1));
  if (!identity.framed) throw new CoreProtocolError("Unsupported core handshake.");
  return identity;
}
