import { MessageChannelMain, type MessagePortMain, type WebContents } from "electron";

// The renderer's only connection to Host daemon (ADR-0083): main bridges one end of a MessagePort pair onto
// its shared Unix socket mux and passes the other through preload to the page's channel worker. Terminals,
// Files, Chat, and every RPC are streams on that port.

export const secureChannels = {
  /** Renderer -> main process: request a channel for one request ID. */
  connect: "secure-channel-connect",
  /** Main process -> preload: answer that request with an offer and, for `port`, the port itself. */
  link: "secure-channel-link",
} as const;

export type SecureChannelOffer = { kind: "port" } | { kind: "unavailable" };

/** The workbench window receiving the port. */
export interface SecureChannelWindow {
  readonly contents: WebContents;
  readonly lifetime: AbortSignal;
}

export class SecureChannelBridge {
  readonly #openMux: (port: MessagePortMain, lifetime: AbortSignal) => Promise<void>;

  /** `openMux` bridges a renderer mux port onto the main process's Unix socket mux. */
  constructor(openMux: (port: MessagePortMain, lifetime: AbortSignal) => Promise<void>) {
    this.#openMux = openMux;
  }

  /** Answer one renderer request with a bridged port, or `unavailable` when the bridge fails. */
  async connect({ contents, lifetime }: SecureChannelWindow, request: string): Promise<void> {
    const deliver = (link: SecureChannelOffer, ports: MessagePortMain[] = []) => {
      if (contents.isDestroyed() || lifetime.aborted) for (const port of ports) port.close();
      else contents.postMessage(secureChannels.link, { request, link }, ports);
    };
    const { port1, port2 } = new MessageChannelMain();
    try {
      await this.#openMux(port1, lifetime);
      deliver({ kind: "port" }, [port2]);
    } catch (error) {
      if (!lifetime.aborted) console.error(error);
      port1.close();
      port2.close();
      deliver({ kind: "unavailable" });
    }
  }
}
