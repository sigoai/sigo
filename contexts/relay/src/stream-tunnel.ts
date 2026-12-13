import { MAX_TUNNEL_FRAME } from "@sigo/relay-tunnel/limits";

// Generic payload-agnostic streaming tunnel over the Relay (ADR-0028, ADR-0038, SIGO-419):
// clients open a registered stream route inside an end-to-end encrypted HPKE tunnel, and Host daemon bridges it to the
// matching local listener WebSocket (trusted device identity + observe proof of key possession in query param `proof`).
// - Initial request body is forwarded verbatim in the local WebSocket handshake query param `proof`.
// - Downstream: each local WebSocket binary message is forwarded as response data frames (chunks are not message-aligned).
// - Upstream: each client message is split into continuation request frames prefixed with a leading more/last byte and
//   reassembled on Host daemon up to the route's `maxMessageBytes` before forwarding to the local WebSocket.
// The tunnel never inspects or references any channel payload format (terminal records, files, etc.).

/** Default max size of a single reassembled upstream message when a route does not specify one. */
export const DEFAULT_MAX_STREAM_MESSAGE_BYTES: number = 1024 * 1024;

/** Default upper bound on unsent downstream bytes queued toward Relay before closing a stalled stream. */
export const DEFAULT_MAX_STREAM_PENDING_DOWNSTREAM_BYTES: number = 8 * 1024 * 1024;

/** First-byte marker for upstream pieces. */
export const streamPiece: { readonly more: 0; readonly last: 1 } = { more: 0, last: 1 } as const;

/** Max size per upstream piece (excluding the leading flag byte): fits inside one tunnel frame with the flag byte and 16-byte AES-GCM tag. */
export const MAX_STREAM_PIECE: number = MAX_TUNNEL_FRAME - 16 - 1;

/** Max size per downstream message-framed piece (excluding the leading flag byte): reserves 1 byte for `responseFrame.data`, 1 byte for the piece flag, and 16 bytes for the AES-GCM tag. */
export const MAX_DOWNSTREAM_STREAM_PIECE: number = MAX_TUNNEL_FRAME - 16 - 2;

/** Downstream framing mode for a streaming tunnel route (`"raw"` forwards raw byte chunks; `"message"` preserves WebSocket binary message boundaries across `MAX_RESPONSE_CHUNK` splits). */
export type StreamDownstreamFraming = "raw" | "message";

/** Payload-agnostic streaming tunnel route registered on Host daemon and bridged over the Relay. */
export interface StreamTunnelRoute {
  /** Request path on the local listener and Relay tunnel (e.g. `/api/terminal/records`, `/api/files/channel`). */
  readonly path: string;
  /** WebSocket subprotocol offered on the local listener upgrade handshake (e.g. `sigo.terminal-records.v1`, `sigo.files.v1`). */
  readonly protocol: string;
  /** Content-Type sent in the encrypted 200 tunnel response header (defaults to `"application/octet-stream"`). */
  readonly contentType?: string;
  /** Max size of a single reassembled message in bytes (defaults to `DEFAULT_MAX_STREAM_MESSAGE_BYTES`). */
  readonly maxMessageBytes?: number;
  /** Max pending downstream bytes queued toward Relay before closing a stalled tunnel (defaults to `DEFAULT_MAX_STREAM_PENDING_DOWNSTREAM_BYTES`). */
  readonly maxPendingDownstreamBytes?: number;
  /** Stable JSON error code returned on 502 when the local WebSocket fails to open (defaults to `"stream_unavailable"`). */
  readonly unavailableError?: string;
  /** Downstream framing mode (defaults to `"raw"` for self-delimiting byte streams like terminal records; set `"message"` for message-framed channels like Files). */
  readonly downstreamFraming?: StreamDownstreamFraming;
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0)
    throw new RangeError(`${label} must be a positive integer.`);
}

/**
 * Split a message into plaintext continuation pieces (leading more/last byte).
 * Empty messages produce no frames; messages exceeding `maxMessageBytes` throw.
 */
export function splitStreamMessage(
  message: Uint8Array,
  maxMessageBytes: number = DEFAULT_MAX_STREAM_MESSAGE_BYTES,
  maxPieceBytes: number = MAX_STREAM_PIECE,
): Uint8Array<ArrayBuffer>[] {
  assertPositiveInteger(maxMessageBytes, "maxMessageBytes");
  assertPositiveInteger(maxPieceBytes, "maxPieceBytes");
  if (maxPieceBytes > MAX_STREAM_PIECE)
    throw new RangeError(`maxPieceBytes cannot exceed ${MAX_STREAM_PIECE}.`);
  if (message.byteLength === 0) return [];
  if (message.byteLength > maxMessageBytes) throw new Error("Stream tunnel message is too large.");
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  for (let offset = 0; offset < message.byteLength; offset += maxPieceBytes) {
    const end = Math.min(offset + maxPieceBytes, message.byteLength);
    const piece = new Uint8Array(end - offset + 1);
    piece[0] = end === message.byteLength ? streamPiece.last : streamPiece.more;
    piece.set(message.subarray(offset, end), 1);
    pieces.push(piece);
  }
  return pieces;
}

/**
 * Reassembles continuation pieces into complete messages: throws on invalid leading byte,
 * empty piece, or exceeding `maxMessageBytes` (caller closes the tunnel).
 */
export class StreamMessageAssembler {
  readonly #maxMessageBytes: number;
  #parts: Uint8Array[] = [];
  #length = 0;

  constructor(maxMessageBytes: number = DEFAULT_MAX_STREAM_MESSAGE_BYTES) {
    assertPositiveInteger(maxMessageBytes, "maxMessageBytes");
    this.#maxMessageBytes = maxMessageBytes;
  }

  /** Whether a partial message is buffered awaiting a trailing `streamPiece.last` piece. */
  get hasPending(): boolean {
    return this.#parts.length > 0;
  }

  /** Receive one piece; returns the assembled message when the last piece arrives. */
  push(piece: Uint8Array): Uint8Array<ArrayBuffer> | undefined {
    const flag = piece[0];
    if ((flag !== streamPiece.more && flag !== streamPiece.last) || piece.byteLength < 2)
      throw new Error("Invalid stream tunnel piece.");
    const body = piece.subarray(1);
    if (this.#length + body.byteLength > this.#maxMessageBytes)
      throw new Error("Stream tunnel message is too large.");
    this.#parts.push(body);
    this.#length += body.byteLength;
    if (flag === streamPiece.more) return undefined;
    const message = new Uint8Array(this.#length);
    let offset = 0;
    for (const part of this.#parts) {
      message.set(part, offset);
      offset += part.byteLength;
    }
    this.#parts = [];
    this.#length = 0;
    return message;
  }
}
