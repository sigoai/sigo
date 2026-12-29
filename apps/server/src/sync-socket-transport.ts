import { encodeHibernationRPCEvent } from "@orpc/server/hibernation";

interface SyncSocketAttachment {
  readonly socketId: string;
  readonly syncStreamId: string | null;
}

function closeQuietly(socket: WebSocket): void {
  try {
    socket.close(1011, "delivery_failed");
  } catch {
    // It was already closing.
  }
}

/** Delivers events using hibernated socket attachments. Callers own admission and authorization. */
export class SyncSocketTransport<Attachment extends SyncSocketAttachment> {
  private readonly state: DurableObjectState;
  private readonly readAttachment: (socket: WebSocket) => Attachment | null;

  constructor(state: DurableObjectState, readAttachment: (socket: WebSocket) => Attachment | null) {
    this.state = state;
    this.readAttachment = readAttachment;
  }

  open(request: Request, protocol: string, attachment: Attachment): Response {
    const pair = new WebSocketPair();
    const server = pair[1];
    this.state.acceptWebSocket(server);
    server.serializeAttachment(attachment);
    const headers = new Headers();
    const protocols = request.headers.get("Sec-WebSocket-Protocol") ?? "";
    if (protocols.split(",").some((entry) => entry.trim() === protocol)) {
      headers.set("Sec-WebSocket-Protocol", protocol);
    }
    return new Response(null, { status: 101, webSocket: pair[0], headers });
  }

  subscribe(
    socket: WebSocket,
    streamId: string,
    fallback: Attachment,
    initial: Iterable<unknown>,
  ): void {
    const attachment = this.readAttachment(socket) ?? fallback;
    socket.serializeAttachment({ ...attachment, syncStreamId: streamId });
    for (const event of initial) socket.send(encodeHibernationRPCEvent(streamId, event));
  }

  /** Sends each open stream the events `eventsFor` returns for that socket's own account. */
  broadcast(
    eventsFor: (attachment: Attachment) => readonly unknown[],
    excludeSocketId?: string,
  ): void {
    for (const socket of this.state.getWebSockets()) {
      const attachment = this.readAttachment(socket);
      if (!attachment?.syncStreamId || attachment.socketId === excludeSocketId) continue;
      try {
        for (const event of eventsFor(attachment)) {
          socket.send(encodeHibernationRPCEvent(attachment.syncStreamId, event));
        }
      } catch {
        // The client missed a change. Closing makes it connect again and catch up from its sequence.
        closeQuietly(socket);
      }
    }
  }
}
