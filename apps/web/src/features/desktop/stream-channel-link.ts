import { z } from "zod";

import type { DesktopWorkbench } from "./desktop-workbench.ts";

// Desktop stream channel link negotiation (ADR-0038 Files, ADR-0012 Chat): mirrors `terminal-records.ts`.
// Requests a channel link from the Electron main process, which replies asynchronously with a direct
// MessagePort (when Host daemon is hosted) or Host daemon's loopback WebSocket URL.

export type DesktopStreamLink =
  | { readonly kind: "port"; readonly port: MessagePort }
  | { readonly kind: "websocket"; readonly url: string }
  | { readonly kind: "unavailable" };

/** Channels negotiated this way, with the bridge method that requests them and the window message tag of the reply. */
const CHANNELS = {
  files: { bridge: "filesChannel", tag: "files-channel-link" },
  conversations: { bridge: "conversationsChannel", tag: "conversations-channel-link" },
} as const;

export type DesktopStreamChannel = keyof typeof CHANNELS;

const linkMessageSchema = z.object({
  sigo: z.enum([CHANNELS.files.tag, CHANNELS.conversations.tag]),
  link: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("port") }),
    z.object({ kind: z.literal("websocket"), url: z.url({ protocol: /^ws$/ }) }),
    z.object({ kind: z.literal("unavailable") }),
  ]),
});

/** Pending requests per reply tag; the main process answers each channel's requests in order. */
const waiting = new Map<string, ((link: DesktopStreamLink) => void)[]>();
let listening = false;

function listen(): void {
  if (listening) return;
  listening = true;
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window) return;
    const message = linkMessageSchema.safeParse(event.data);
    if (!message.success) return;
    const [port] = event.ports;
    const resolve = waiting.get(message.data.sigo)?.shift();
    const { link } = message.data;
    const offer: DesktopStreamLink =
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

/** Requests a channel link from the Desktop main process; undefined when this Desktop build cannot provide one. */
export function requestDesktopStreamLink(
  desktop: DesktopWorkbench,
  channel: DesktopStreamChannel,
): Promise<DesktopStreamLink> | undefined {
  const { bridge, tag } = CHANNELS[channel];
  const connector = desktop[bridge];
  if (!connector) return undefined;
  listen();
  return new Promise((resolve) => {
    const queue = waiting.get(tag) ?? [];
    waiting.set(tag, queue);
    queue.push(resolve);
    connector.connect();
  });
}
