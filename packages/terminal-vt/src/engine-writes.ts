import { send, writeMessage, type TerminalState } from "./engine-types.ts";
// Coalesced terminal write delivery for the local terminal engine (engine.ts).
import type { OutputTrace } from "./protocol.ts";

export interface PendingWrite {
  bytes: Uint8Array;
  transfer: boolean;
  traces?: readonly number[];
}

/** Deliver queued bytes to their respective workers (one message per terminal, concatenated in arrival order; exclusive buffers transfer zero-copy). */
export function drainWrites(
  writes: Map<string, PendingWrite[]>,
  stateOf: (id: string) => TerminalState | undefined,
): void {
  for (const [id, parts] of writes) {
    const state = stateOf(id);
    if (!state) continue;
    if (parts.length === 1) {
      const first = parts[0];
      if (!first) continue;
      const { bytes, transfer } = first;
      const traces = first.traces?.map((trace) => ({ id: trace, end: bytes.length }));
      const message = writeMessage(id, bytes, traces);
      if (
        transfer &&
        bytes.buffer instanceof ArrayBuffer &&
        bytes.byteOffset === 0 &&
        bytes.byteLength === bytes.buffer.byteLength
      ) {
        state.slot.port.postMessage(message, [bytes.buffer]);
      } else {
        send(state.slot.port, message);
      }
      continue;
    }
    if (parts.length > 1) {
      const bytes = new Uint8Array(parts.reduce((total, part) => total + part.bytes.byteLength, 0));
      let offset = 0;
      let traces: OutputTrace[] | undefined;
      for (const part of parts) {
        bytes.set(part.bytes, offset);
        offset += part.bytes.byteLength;
        if (part.traces)
          for (const trace of part.traces) (traces ??= []).push({ id: trace, end: offset });
      }
      state.slot.port.postMessage(writeMessage(id, bytes, traces), [bytes.buffer]);
    }
  }
  writes.clear();
}
