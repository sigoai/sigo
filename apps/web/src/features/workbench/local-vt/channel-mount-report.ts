import type { Sending } from "./channel-mount-types.ts";
import type { FromChannel } from "./channel-protocol.ts";

// Unsent/unknown reporting for one ChannelMount: coalesce input bytes into one message while replying per
// image paste and per guarded input, so the pane can show the exact outcome.

interface ReportPorts {
  readonly mountId: number;
  post(message: FromChannel): void;
  dropTrace(trace: number): void;
}

/** Coalesce unsent inputs into one `unsent` message; reply paste rejected per image and guarded inputs as aborted. */
export function reportUnsent(ports: ReportPorts, ...items: Sending[]) {
  let bytes = 0;
  for (const item of items)
    if (item.kind === "input") {
      if (item.trace !== undefined) ports.dropTrace(item.trace);
      if (item.guardedId !== undefined) {
        ports.post({
          t: "guardedInput",
          mountId: ports.mountId,
          guardedId: item.guardedId,
          result: "aborted",
        });
      } else {
        bytes += item.data.byteLength;
      }
    } else rejectPaste(ports, item.image.pasteId);
  if (bytes) ports.post({ t: "unsent", mountId: ports.mountId, bytes });
}

/** Coalesce in-flight inputs with lost receipts into one `unknown` message; reply paste and guarded inputs as unknown. */
export function reportUnknown(ports: ReportPorts, ...items: Sending[]) {
  let bytes = 0;
  for (const item of items)
    if (item.kind === "input") {
      if (item.trace !== undefined) ports.dropTrace(item.trace);
      if (item.guardedId !== undefined) {
        ports.post({
          t: "guardedInput",
          mountId: ports.mountId,
          guardedId: item.guardedId,
          result: "unknown",
        });
      } else {
        bytes += item.data.byteLength;
      }
    } else
      ports.post({
        t: "paste",
        mountId: ports.mountId,
        pasteId: item.image.pasteId,
        result: "unknown",
      });
  if (bytes) ports.post({ t: "unknown", mountId: ports.mountId, bytes });
}

export function rejectPaste(ports: ReportPorts, pasteId: number) {
  ports.post({ t: "paste", mountId: ports.mountId, pasteId, result: "rejected" });
}
