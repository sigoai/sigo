import { z } from "zod";

import type { DesktopWorkbench } from "./desktop-workbench.ts";

// Desktop terminal data channel (ADR-0028, SIGO-289): the page requests a link from the main process,
// which replies based on how Host daemon is run - a direct MessagePort to Host daemon when managed, or
// Host daemon's loopback WebSocket URL when unmanaged (started from CLI or dev mode). Preload posts the
// reply to window as a `{sigo: "terminal-records-link"}` message (contextBridge cannot pass MessagePort),
// and the page hands it to the data-channel worker.

/** A data-channel offer returned by the main process (non-port fields; the port arrives in message.ports). */
const linkMessageSchema = z.object({
  sigo: z.literal("terminal-records-link"),
  link: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("port") }),
    z.object({ kind: z.literal("websocket"), url: z.url({ protocol: /^ws$/ }) }),
    z.object({ kind: z.literal("unavailable") }),
  ]),
});

export type DesktopRecordLink =
  | { kind: "port"; port: MessagePort }
  | { kind: "websocket"; url: string }
  | { kind: "unavailable" };

/** Pending link requests (FIFO: the main process replies in request order). */
const waiting: ((link: DesktopRecordLink) => void)[] = [];
let listening = false;

function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window) return;
    const message = linkMessageSchema.safeParse(event.data);
    if (!message.success) return;
    const [port] = event.ports;
    const resolve = waiting.shift();
    const { link } = message.data;
    const offer: DesktopRecordLink =
      link.kind === "port"
        ? port
          ? { kind: "port", port }
          : { kind: "unavailable" }
        : link.kind === "websocket"
          ? { kind: "websocket", url: link.url }
          : { kind: "unavailable" };
    if (resolve) resolve(offer);
    // No waiter left (should not happen): close the port immediately.
    else if (offer.kind === "port") offer.port.close();
  });
}

/** Requests a data channel from the main process; undefined when the bridge lacks this capability (older Desktop). */
export function requestDesktopRecordLink(
  desktop: DesktopWorkbench,
): Promise<DesktopRecordLink> | undefined {
  const records = desktop.terminalRecords;
  if (!records) return undefined;
  listen();
  return new Promise((resolve) => {
    waiting.push(resolve);
    records.connect();
  });
}
