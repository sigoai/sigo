import { z } from "zod";

// MessagePort transport for the terminal data channel (ADR-0028, SIGO-289): desktop-hosted Host daemon reaches
// the client's data channel worker directly over a MessagePort using the exact same record format as WebSocket (see `records.ts`).
//
// - Host daemon -> client: each message is a `Uint8Array` (one or more downstream records).
// - Client -> Host daemon: a `Uint8Array` (upstream records), or `{ ack }`: incremental downstream byte count processed by the client.
//   MessagePort has no send buffer to inspect, so Host daemon uses (sent - acked) as pending bytes for backpressure, equivalent to WebSocket bufferedAmount.
// - Close: either side calls `close()` on the port; the other side receives the port close event (Electron MessagePort extension). Host daemon sends
//   an `end` record before closing.

/** Client sends an ack after accumulating this many processed bytes (or after the current message batch if lower). */
export const RECORD_PORT_ACK_BYTES: number = 64 * 1024;

export interface RecordPortAck {
  ack: number;
}
export const recordPortAckSchema: z.ZodType<RecordPortAck> = z.strictObject({
  ack: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});

/** One port message from client -> Host daemon. */
export type RecordPortUpstream = Uint8Array | RecordPortAck;
export const recordPortUpstreamSchema: z.ZodType<RecordPortUpstream> = z.union([
  z.instanceof(Uint8Array),
  recordPortAckSchema,
]);
