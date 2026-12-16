import { fromHex } from "@sigo/golden-vectors/io";

import { createMemoryCarrierPair } from "../../src/carrier.ts";
import { openLocalSession } from "../../src/session.ts";

// Malformed mux frames sent by an initiator to a plaintext responder session. Each vector lists
// the frames in order and the language-neutral code of the error that closes the session.

const MESSAGES = {
  invalid_frame: "Invalid mux frame.",
  invalid_stream_id: "Invalid stream ID.",
  invalid_peer_stream_id: "Invalid or excessive peer stream IDs.",
  invalid_open: "Invalid stream OPEN frame.",
  unopened_stream: "Frame references an unopened stream.",
  invalid_credit: "Invalid stream credit.",
  credit_out_of_order: "Stream credit exceeds the window or is out of order.",
  invalid_data: "Invalid stream DATA.",
  invalid_message_lengths: "Invalid stream message lengths.",
  message_length_mismatch: "Stream message length mismatch.",
  invalid_close: "Invalid stream CLOSE.",
  invalid_reset: "Invalid stream RESET.",
} as const;
export type MuxErrorCode = keyof typeof MESSAGES;

/**
 * Frame hex: type, stream ID 1, then the payload. A DATA payload is flags, then on a start chunk the
 * original and encoded lengths (u32 big-endian), then the chunk.
 */
const on1 = (type: string, payload = "") => `${type}00000001${payload}`;
const OPEN_1 = on1("10", "0200");
const DATA_ONE_BYTE = on1("11", "03000000010000000141");

export const MUX_ERROR_INPUTS: { name: string; frames: string[] }[] = [
  { name: "frame-shorter-than-header", frames: ["11000000"] },
  { name: "unknown-frame-type", frames: [on1("15")] },
  { name: "zero-stream-id", frames: ["10000000000200"] },
  { name: "open-with-responder-parity", frames: ["10000000020200"] },
  { name: "open-not-increasing", frames: ["10000000030200", OPEN_1] },
  { name: "open-unknown-priority", frames: [on1("10", "0500")] },
  { name: "open-unknown-flags", frames: [on1("10", "0202")] },
  { name: "open-compressible-terminal", frames: [on1("10", "0101")] },
  { name: "open-metadata-too-large", frames: [on1("10", `0200${"61".repeat(1025)}`)] },
  { name: "data-for-unopened-stream", frames: [DATA_ONE_BYTE] },
  { name: "credit-wrong-length", frames: [OPEN_1, on1("12", "000000")] },
  { name: "credit-zero-amount", frames: [OPEN_1, on1("12", "0000000000")] },
  { name: "credit-exceeds-window", frames: [OPEN_1, on1("12", "0000000001")] },
  { name: "data-unknown-flag", frames: [OPEN_1, on1("11", "08")] },
  { name: "data-continuation-without-start", frames: [OPEN_1, on1("11", "0241")] },
  {
    name: "data-start-twice",
    frames: [OPEN_1, on1("11", "01000000020000000241"), on1("11", "01000000020000000241")],
  },
  {
    name: "data-length-mismatch",
    frames: [OPEN_1, on1("11", "030000000200000002414243")],
  },
  {
    name: "data-lengths-differ-uncompressed",
    frames: [OPEN_1, on1("11", "03000000020000000341")],
  },
  {
    name: "data-compressed-on-plain-stream",
    frames: [OPEN_1, on1("11", "0700000400000000020300")],
  },
  {
    name: "data-message-too-large",
    frames: [OPEN_1, on1("11", "01040000010400000141")],
  },
  { name: "close-with-payload", frames: [OPEN_1, on1("13", "00")] },
  { name: "close-twice", frames: [OPEN_1, on1("13"), on1("13")] },
  { name: "data-after-close", frames: [OPEN_1, on1("13"), DATA_ONE_BYTE] },
  { name: "reset-with-payload", frames: [OPEN_1, on1("14", "00")] },
];

export function codeOf(error: Error): MuxErrorCode {
  const found = Object.entries(MESSAGES).find(([, message]) => message === error.message);
  if (!found) throw new Error(`Unmapped mux error: ${error.message}`);
  return found[0] as MuxErrorCode;
}

/** Deliver the frames to a fresh responder session and return the error that closed it. */
export async function closeReason(frames: readonly string[]): Promise<Error> {
  const [client, host] = createMemoryCarrierPair();
  const [responder] = await Promise.all([openLocalSession(host, "responder"), client.open()]);
  for (const frame of frames) await client.send(fromHex(frame));
  return responder.closed;
}

export async function muxErrorVectors(): Promise<
  { name: string; frames: string[]; error: MuxErrorCode }[]
> {
  const vectors = [];
  for (const input of MUX_ERROR_INPUTS)
    vectors.push({ ...input, error: codeOf(await closeReason(input.frames)) });
  return vectors;
}
