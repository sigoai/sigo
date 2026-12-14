import { z } from "zod";

import type { DesktopWorkbench } from "./desktop-workbench.ts";

const linkSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("port") }),
  z.object({ kind: z.literal("websocket"), origin: z.url({ protocol: /^http$/ }) }),
  z.object({ kind: z.literal("unavailable") }),
  z.object({ kind: z.literal("update-required") }),
]);
const messageSchema = z.object({
  sigo: z.literal("secure-channel-link"),
  request: z.guid(),
  link: linkSchema,
});
export type DesktopSecureChannelLink =
  | Exclude<z.infer<typeof linkSchema>, { kind: "port" }>
  | { kind: "port"; port: MessagePort };

/** Request an authenticated Local owner carrier without exposing the cookie to the renderer. */
export async function requestDesktopSecureChannel(
  desktop: DesktopWorkbench,
  signal: AbortSignal,
): Promise<DesktopSecureChannelLink> {
  const connector = desktop.secureChannel;
  if (!connector) return { kind: "unavailable" };
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const request = crypto.randomUUID();
    const active = AbortSignal.any([signal, AbortSignal.timeout(21_000)]);
    function cancel() {
      // Retain the receiver for a late IPC transfer so the unused port is closed.
      reject(active.reason);
    }
    function receive(event: MessageEvent<unknown>) {
      if (event.source !== window) return;
      const message = messageSchema.safeParse(event.data);
      if (!message.success || message.data.request !== request) return;
      clearTimeout(expire);
      window.removeEventListener("message", receive);
      active.removeEventListener("abort", cancel);
      const [port] = event.ports;
      if (active.aborted) {
        port?.close();
        return;
      }
      const { link } = message.data;
      if (link.kind === "port") resolve(port ? { kind: "port", port } : { kind: "unavailable" });
      else resolve(link);
    }
    const expire = setTimeout(() => window.removeEventListener("message", receive), 22_000);
    window.addEventListener("message", receive);
    active.addEventListener("abort", cancel, { once: true });
    connector.connect(request);
  });
}
