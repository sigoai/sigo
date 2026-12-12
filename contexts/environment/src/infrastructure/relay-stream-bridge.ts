import { MAX_RESPONSE_CHUNK } from "@sigo/relay-tunnel";
import {
  DEFAULT_MAX_STREAM_MESSAGE_BYTES,
  DEFAULT_MAX_STREAM_PENDING_DOWNSTREAM_BYTES,
  MAX_DOWNSTREAM_STREAM_PIECE,
  responseFrame,
  splitStreamMessage,
  StreamMessageAssembler,
  type StreamTunnelRoute,
  type TunnelResponseHead,
} from "@sigo/relay/contract";

// Relay tunnel <-> local streaming WebSocket channel (ADR-0028, ADR-0038, SIGO-419):
// when a client requests a registered stream route via Relay, Host daemon's relay connector opens the matching local
// WebSocket as a trusted device (`X-Sigo-Tunnel` + AccessSession cookie + observe holder proof in query string)
// instead of HTTP, relaying binary bytes both ways without inspecting payload format. Authorization and protocol rules
// are enforced by the local channel handler per device identity.

const encoder = new TextEncoder();

/**
 * Node's WebSocket (undici) accepts `{ protocols, headers }` so trusted-device headers can be sent on handshake.
 * DOM types lack this overload, so declare Node's actual signature here.
 */
type NodeWebSocketConstructor = new (
  url: URL,
  init: { protocols: string[]; headers: Record<string, string> },
) => WebSocket;
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Node runtime WebSocket supports the init object, which DOM types omit
const NodeWebSocket = WebSocket as unknown as NodeWebSocketConstructor;

export interface StreamBridgeOptions {
  /** Stream route definition specifying local path, subprotocol, content type, and limits. */
  route: StreamTunnelRoute;
  /** Local listener (port hosting the channel WebSocket) and its origin. */
  local: { port: number; origin: URL; tunnelKey: string };
  /** Initial request body (e.g. JSON observe holder proof). */
  proof: string;
  /** AccessSession cookie for this tunnel. */
  cookie: string | undefined;
  /** Tunnel lifetime signal; closes the local WebSocket when aborted. */
  signal: AbortSignal;
  /** Send one response frame (headers, data, end), encrypted in order. */
  send(kind: number, content?: Uint8Array<ArrayBuffer>): Promise<void>;
  /** Sequential plaintext chunks from follow-up client requests (upstream pieces). Throws or ends when the tunnel closes. */
  followUps: AsyncIterable<Uint8Array<ArrayBuffer>>;
}

/** Local stream channel WebSocket URL: encodes the proof verbatim as base64url in the query string (handshakes have no body). */
export function localStreamUrl(port: number, path: string, proof: string): URL {
  const url = new URL(path, `ws://127.0.0.1:${port}`);
  if (proof) url.searchParams.set("proof", Buffer.from(proof).toString("base64url"));
  return url;
}

/**
 * Bridge a binary WebSocket stream channel until either side closes. Returns 502 if the local WebSocket fails to open
 * (invalid proof, expired session, or rejected by Host daemon); otherwise returns 200 and sends an end frame on close.
 */
export async function bridgeStreamTunnel(options: StreamBridgeOptions): Promise<void> {
  const { route, local, signal } = options;
  const maxMessageBytes = route.maxMessageBytes ?? DEFAULT_MAX_STREAM_MESSAGE_BYTES;
  const maxPendingDownstreamBytes =
    route.maxPendingDownstreamBytes ?? DEFAULT_MAX_STREAM_PENDING_DOWNSTREAM_BYTES;
  const contentType = route.contentType ?? "application/octet-stream";
  const unavailableError = route.unavailableError ?? "stream_unavailable";
  const send = (kind: number, content?: Uint8Array<ArrayBuffer>) => options.send(kind, content);
  const socket = new NodeWebSocket(localStreamUrl(local.port, route.path, options.proof), {
    protocols: [route.protocol],
    headers: {
      Origin: local.origin.origin,
      "X-Sigo-Tunnel": local.tunnelKey,
      ...(options.cookie && { Cookie: options.cookie }),
    },
  });
  socket.binaryType = "arraybuffer";
  const stop = () => socket.close();
  signal.addEventListener("abort", stop, { once: true });
  // Attach downstream handling before handshake: local channels may send an initial frame immediately on open
  // (e.g. terminal `hello`), so waiting until response headers finish would drop early frames. Messages queue
  // behind `headersSent` and flush right after 200 headers.
  let pending = 0;
  let sendHeaders!: () => void;
  const headersSent = new Promise<void>((resolve) => {
    sendHeaders = resolve;
  });
  let downstream = headersSent;
  socket.addEventListener("message", ({ data }) => {
    if (!(data instanceof ArrayBuffer) || data.byteLength === 0) return;
    pending += data.byteLength;
    if (pending > maxPendingDownstreamBytes) {
      socket.close();
      return;
    }
    const bytes = new Uint8Array(data);
    downstream = downstream.then(async () => {
      if (route.downstreamFraming === "message") {
        const pieces = splitStreamMessage(bytes, maxMessageBytes, MAX_DOWNSTREAM_STREAM_PIECE);
        for (const piece of pieces) await send(responseFrame.data, piece);
      } else {
        for (let offset = 0; offset < bytes.byteLength; offset += MAX_RESPONSE_CHUNK)
          await send(responseFrame.data, bytes.slice(offset, offset + MAX_RESPONSE_CHUNK));
      }
      pending -= bytes.byteLength;
    });
    downstream.catch(() => socket.close());
  });
  try {
    const opened = await new Promise<boolean>((resolve) => {
      socket.addEventListener("open", () => resolve(true), { once: true });
      socket.addEventListener("close", () => resolve(false), { once: true });
    });
    const closed = new Promise<void>((resolve) => {
      if (socket.readyState === WebSocket.CLOSED) resolve();
      else socket.addEventListener("close", () => resolve(), { once: true });
    });
    if (!opened) {
      const head: TunnelResponseHead = { status: 502, contentType: "application/json" };
      await send(responseFrame.headers, encoder.encode(JSON.stringify(head)));
      await send(responseFrame.data, encoder.encode(JSON.stringify({ error: unavailableError })));
      await send(responseFrame.end);
      return;
    }
    const head: TunnelResponseHead = { status: 200, contentType };
    await send(responseFrame.headers, encoder.encode(JSON.stringify(head)));
    sendHeaders();

    const upstream = (async () => {
      const assembler = new StreamMessageAssembler(maxMessageBytes);
      for await (const piece of options.followUps) {
        const message = assembler.push(piece);
        if (message && socket.readyState === WebSocket.OPEN) socket.send(message);
      }
    })();
    upstream.catch(() => socket.close());

    await closed;
    await downstream.catch(() => undefined);
    if (!signal.aborted) await send(responseFrame.end);
  } finally {
    signal.removeEventListener("abort", stop);
    socket.close();
  }
}
