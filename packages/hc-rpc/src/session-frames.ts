// Framed and newline-delimited buffer decoding for a core RPC session (session.ts).
import { FRAME_KIND, HEADER_BYTES, MAX_MESSAGE_BYTES } from "./framing.ts";
import { EMPTY_BUFFER } from "./session-types.ts";

export interface FrameSink {
  readonly framed: boolean;
  isOpen(): boolean;
  onControlPayload(payload: Buffer): void;
  onControlCredit(bytes: number): void;
  /** Route a channel frame to event/attach channels; false when no channel owns it. */
  routeChannel(channel: number, kind: number, payload: Buffer): boolean;
  hasClosing(channel: number): boolean;
  deleteClosing(channel: number): void;
  fail(message: string, cause?: unknown): void;
}

/** Decode all complete frames in `buffer`, returning the unused remainder. */
export function drainFrames(buffer: Buffer, sink: FrameSink): Buffer {
  try {
    if (sink.framed) {
      let offset = 0;
      try {
        while (sink.isOpen() && buffer.length - offset >= HEADER_BYTES) {
          const channel = buffer.readUInt32LE(offset);
          const kind = buffer.readUInt8(offset + 4);
          const length = buffer.readUInt32LE(offset + 5);
          if (length > MAX_MESSAGE_BYTES) {
            offset = buffer.length;
            sink.fail("Core frame exceeds limit.");
            return EMPTY_BUFFER;
          }
          if (buffer.length - offset < HEADER_BYTES + length) break;
          const payloadStart = offset + HEADER_BYTES;
          offset = payloadStart + length;
          const payload = buffer.subarray(payloadStart, offset);
          if (channel === 0 && kind === FRAME_KIND.DATA) {
            sink.onControlPayload(payload);
            continue;
          }
          if (channel === 0 && kind === FRAME_KIND.CREDIT) {
            if (payload.length !== 4) {
              offset = buffer.length;
              sink.fail("Invalid CREDIT frame on channel 0.");
              return EMPTY_BUFFER;
            }
            sink.onControlCredit(payload.readUInt32LE(0));
            continue;
          }
          if (channel > 0) {
            if (sink.routeChannel(channel, kind, payload)) continue;
            if (sink.hasClosing(channel)) {
              // Channel closed by this side: frames sent by core before receiving CLOSE still arrive normally and are discarded; retire the channel ID only when CLOSE is echoed.
              if (kind === FRAME_KIND.CLOSE) sink.deleteClosing(channel);
              continue;
            }
            if (kind === FRAME_KIND.CLOSE || kind === FRAME_KIND.CREDIT) {
              // Peer CLOSE/CREDIT echo received after actively unsubscribing with CLOSE: safely ignore and keep the control session open.
              continue;
            }
          }
          offset = buffer.length;
          sink.fail(`Unexpected control frame on channel ${channel} kind ${kind}.`);
          return EMPTY_BUFFER;
        }
      } finally {
        if (offset >= buffer.length) {
          buffer = EMPTY_BUFFER;
        } else if (offset > 0) {
          // Detach small trailing partial frame bytes so large 64 KiB socket slabs are never pinned across turns.
          buffer = Buffer.from(buffer.subarray(offset));
        }
      }
      return buffer;
    }
    while (sink.isOpen() && buffer.length > 0) {
      const newline = buffer.indexOf(10);
      if (newline < 0) {
        if (buffer.length > MAX_MESSAGE_BYTES) {
          sink.fail("Core line exceeds limit.");
        }
        return buffer;
      }
      if (newline > MAX_MESSAGE_BYTES) {
        sink.fail("Core line exceeds limit.");
        return buffer;
      }
      const line = buffer.subarray(0, newline);
      buffer = buffer.subarray(newline + 1);
      sink.onControlPayload(line);
    }
    return buffer;
  } catch (error) {
    sink.fail(error instanceof Error ? error.message : "Failed to decode core message.", error);
    return buffer;
  }
}
