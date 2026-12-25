import type { z } from "zod";

import { operationOutput } from "./channel-port.ts";

type OperationError = Extract<z.infer<typeof operationOutput>, { kind: "error" }>["error"];
/** Why a stream closed: the channel Worker's reason, or `ended` when the computer finished it. */
export type StreamCloseReason = OperationError | "ended";

/** When a message left the channel, and when the last one before it was sent, by `epochNow`. */
export interface MessageTimes {
  readonly arrivedAt?: number | undefined;
  readonly sentAt?: number | undefined;
}

export interface StreamTransportEvents {
  open(): void;
  message(bytes: Uint8Array, times: MessageTimes): void;
  close(reason: StreamCloseReason): void;
}

export interface StreamTransport {
  send(bytes: Uint8Array<ArrayBuffer>): void;
  close(): void;
}

/** The feature consumes one mux message at a time, keeping read pressure in the channel Worker. */
export function openChannelPortTransport(
  port: MessagePort,
  events: StreamTransportEvents,
): StreamTransport {
  let closed = false;
  let open = false;
  function finish(reason: StreamCloseReason) {
    if (closed) return;
    closed = true;
    port.postMessage({ kind: "cancel" });
    port.close();
    events.close(reason);
  }
  port.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
    if (closed) return;
    const parsed = operationOutput.safeParse(data);
    if (!parsed.success) return finish("closed");
    const response = parsed.data;
    if (response.kind === "open" && !open) {
      open = true;
      events.open();
    } else if (response.kind === "data" && open) {
      events.message(new Uint8Array(response.bytes), response);
    } else if (response.kind === "error") return finish(response.error);
    else return finish(response.kind === "end" ? "ended" : "closed");
    if (!closed) port.postMessage({ kind: "pull" });
  });
  port.addEventListener("close", () => finish("closed"));
  port.start();
  return {
    send(bytes) {
      if (!open || closed) return;
      const buffer = bytes.slice().buffer;
      port.postMessage({ kind: "send", bytes: buffer }, [buffer]);
    },
    close: () => finish("closed"),
  };
}
