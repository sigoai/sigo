import { operationOutput } from "./channel-port.ts";
import type { EnvironmentClient } from "./environment-api.ts";

export interface StreamTransportEvents {
  open(): void;
  message(bytes: Uint8Array): void;
  close(): void;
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
  function finish() {
    if (closed) return;
    closed = true;
    port.postMessage({ kind: "cancel" });
    port.close();
    events.close();
  }
  port.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
    if (closed) return;
    const parsed = operationOutput.safeParse(data);
    if (!parsed.success) return finish();
    const response = parsed.data;
    if (response.kind === "head" && response.status === 200 && !open) {
      open = true;
      events.open();
    } else if (response.kind === "data" && open) {
      events.message(new Uint8Array(response.bytes));
    } else return finish();
    if (!closed) port.postMessage({ kind: "pull" });
  });
  port.addEventListener("close", finish);
  port.start();
  return {
    send(bytes) {
      if (!open || closed) return;
      const buffer = bytes.slice().buffer;
      port.postMessage({ kind: "send", bytes: buffer }, [buffer]);
    },
    close: finish,
  };
}

export async function openEnvironmentStreamTransport(
  client: EnvironmentClient,
  path: string,
  maxMessageBytes: number,
  priority: "bulk" | "metadata",
  events: StreamTransportEvents,
): Promise<StreamTransport> {
  const channel = await client.channel();
  return openChannelPortTransport(channel.open(path, priority, maxMessageBytes), events);
}
