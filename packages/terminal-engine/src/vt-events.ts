import type { VtEvent } from "./vt-types.ts";

const decoder = new TextDecoder();
const CLIPBOARD_TARGETS = ["standard", "selection", "primary"] as const;

/** The parser's event records: kind, target, payload length, payload. */
export function decodeEvents(bytes: Uint8Array<ArrayBuffer>): VtEvent[] {
  const view = new DataView(bytes.buffer);
  const events: VtEvent[] = [];
  for (let at = 0; at + 6 <= bytes.byteLength;) {
    const kind = bytes[at];
    const sub = bytes[at + 1] ?? 0;
    const size = view.getUint32(at + 2, true);
    const payload = bytes.subarray(at + 6, at + 6 + size);
    at += 6 + size;
    if (kind === 1) events.push({ kind: "bell" });
    else if (kind === 2) events.push({ kind: "title", title: decoder.decode(payload) });
    else if (kind === 3)
      events.push({
        kind: "clipboard",
        target: CLIPBOARD_TARGETS[sub] ?? "standard",
        text: decoder.decode(payload),
      });
  }
  return events;
}
