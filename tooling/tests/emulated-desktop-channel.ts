import type { Page } from "@playwright/test";

import { LOCAL_CHANNEL_PATH, LOCAL_CHANNEL_PROTOCOL } from "../../contexts/relay/src/contract.ts";

/**
 * Lets a browser page stand in for Desktop: Desktop main offers a port bridged onto its Unix socket, so this
 * offers a port bridged onto the same mux frames over the page's own Local owner WebSocket. The page's
 * `desktopWorkbench` stub calls it through `window.__sigoTestSecureChannel(request)`.
 */
export function emulateDesktopSecureChannel(page: Page) {
  return page.addInitScript(
    ({ path, protocol }) => {
      Reflect.set(window, "__sigoTestSecureChannel", (request: string) => {
        const { port1, port2 } = new MessageChannel();
        const url = new URL(path, location.origin);
        url.protocol = "ws:";
        const socket = new WebSocket(url, protocol);
        socket.binaryType = "arraybuffer";
        const reply = (kind: "port" | "unavailable", ports: MessagePort[] = []) =>
          window.postMessage(
            { sigo: "secure-channel-link", request, link: { kind } },
            location.origin,
            ports,
          );
        let opened = false;
        socket.addEventListener("open", () => {
          opened = true;
          port1.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
            if (data instanceof Uint8Array) socket.send(new Uint8Array(data));
            else socket.close();
          });
          port1.start();
          reply("port", [port2]);
        });
        socket.addEventListener("message", ({ data }: MessageEvent<ArrayBuffer>) =>
          port1.postMessage(new Uint8Array(data)),
        );
        socket.addEventListener("close", () => {
          port1.postMessage(null);
          port1.close();
          if (!opened) reply("unavailable");
        });
      });
    },
    { path: LOCAL_CHANNEL_PATH, protocol: LOCAL_CHANNEL_PROTOCOL },
  );
}
