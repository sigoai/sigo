import { z } from "zod";

import type { DesktopWorkbench } from "./desktop-workbench.ts";

// Desktop Files channel link negotiation (ADR-0038, SIGO-420): mirrors `terminal-records.ts`.
// Requests a Files channel link from the Electron main process, which replies asynchronously with
// a direct MessagePort (when Companion is hosted) or Companion's loopback WebSocket URL.

const filesLinkMessageSchema = z.object({
  sigo: z.literal("files-channel-link"),
  link: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("port") }),
    z.object({ kind: z.literal("websocket"), url: z.url({ protocol: /^ws$/ }) }),
    z.object({ kind: z.literal("unavailable") }),
  ]),
});

export type DesktopFilesLink =
  | { readonly kind: "port"; readonly port: MessagePort }
  | { readonly kind: "websocket"; readonly url: string }
  | { readonly kind: "unavailable" };

const waiting: ((link: DesktopFilesLink) => void)[] = [];
let listening = false;

function listen(): void {
  if (listening) return;
  listening = true;
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window) return;
    const message = filesLinkMessageSchema.safeParse(event.data);
    if (!message.success) return;
    const [port] = event.ports;
    const resolve = waiting.shift();
    const { link } = message.data;
    const offer: DesktopFilesLink =
      link.kind === "port"
        ? port
          ? { kind: "port", port }
          : { kind: "unavailable" }
        : link.kind === "websocket"
          ? { kind: "websocket", url: link.url }
          : { kind: "unavailable" };
    if (resolve) resolve(offer);
    else if (offer.kind === "port") offer.port.close();
  });
}

/** Requests a Files channel link from the Desktop main process; undefined when unavailable. */
export function requestDesktopFilesLink(
  desktop: DesktopWorkbench,
): Promise<DesktopFilesLink> | undefined {
  const files = desktop.filesChannel;
  if (!files) return undefined;
  listen();
  return new Promise((resolve) => {
    waiting.push(resolve);
    files.connect();
  });
}
