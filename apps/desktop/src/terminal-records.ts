import { CONVERSATIONS_CHANNEL_PATH } from "@sigo/conversations/contract";
import { FILES_CHANNEL_PATH } from "@sigo/files/contract";
import { TERMINAL_RECORDS_PATH } from "@sigo/terminals/contract";
import { MessageChannelMain, type MessagePortMain, type Session, type WebContents } from "electron";

import type { OwnerSession } from "./host-daemon-client.ts";
import {
  isRelaySocket,
  isStreamChannelPath,
  isWorkspaceServiceSocket,
  recordsHandshakeHeaders,
} from "./records-handshake.ts";

// Terminal data channel wiring (ADR-0028, SIGO-289): the main process only connects the page's
// data channel worker to this computer's sole Host daemon (ADR-0014); terminal bytes do not pass
// through the main process.
//
// - Managed Host daemon: create a MessagePort pair; hand one end with the window's Local owner
//   session cookie to managed Host daemon, and pass the other via preload to the page (for the worker).
// - Unmanaged (CLI-started Host daemon or dev mode): tell the page Host daemon's loopback WebSocket URL
//   so the worker connects directly just like a browser; the Local owner cookie is kept from the
//   page and injected here during the handshake (see `records-handshake.ts`).

export const secureChannels = {
  connect: "secure-channel-connect",
  link: "secure-channel-link",
} as const;

export const terminalRecordsChannels = {
  /** Renderer -> main process: request a data channel (when worker opens or reconnects). */
  connect: "terminal-records-connect",
  /** Main process -> preload: return a data channel with a `port`, `websocket` URL, or `unavailable`. */
  link: "terminal-records-link",
} as const;

export const filesChannels = {
  /** Renderer -> main process: request a Files channel (when Files client opens or reconnects). */
  connect: "files-channel-connect",
  /** Main process -> preload: return a Files channel with a `port`, `websocket` URL, or `unavailable`. */
  link: "files-channel-link",
} as const;

export const conversationsChannels = {
  /** Renderer -> main process: request a Chat channel (when the Chat client opens or reconnects). */
  connect: "conversations-channel-connect",
  /** Main process -> preload: return a Chat channel with a `port`, `websocket` URL, or `unavailable`. */
  link: "conversations-channel-link",
} as const;

export type RecordLinkOffer =
  | { kind: "port" }
  | { kind: "websocket"; url: string }
  | { kind: "unavailable" };

/** The single workbench window served by this protocol and its Local owner session. */
export interface RecordsWindow {
  readonly contents: WebContents;
  readonly owner: OwnerSession;
  readonly lifetime: AbortSignal;
}

export interface TerminalRecordsOptions {
  /** Bridge a renderer mux port directly onto the main process's Unix socket mux (`proto` mode). */
  openUnixMux?(port: MessagePortMain, lifetime: AbortSignal): Promise<boolean> | boolean;
  /** Bridge a renderer terminal-records port onto the main process's Unix socket mux (`proto` mode). */
  openUnixRecords?(port: MessagePortMain, lifetime: AbortSignal): Promise<boolean> | boolean;
  openHostedSecureChannel?(port: MessagePortMain, cookie: string): boolean;
  /** Hand a terminal-records port to managed Host daemon; returns false when not managed. */
  openHosted(port: MessagePortMain, cookie: string): boolean;
  /** Hand a Files channel port to managed Host daemon; returns false when not managed. */
  openHostedFiles(port: MessagePortMain, cookie: string): boolean;
  /** Hand a Chat channel port to managed Host daemon; returns false when not managed. */
  openHostedConversations(port: MessagePortMain, cookie: string): boolean;
  /** Current workbench window, or undefined if none. */
  window(): RecordsWindow | undefined;
  /** Discovered Relay origin of the active Service; undefined when local-only or discovery failed. */
  relay(): Promise<URL | undefined>;
  /** Active Account Service for direct Workspace sync. */
  service(): URL | undefined;
}

/** URL filter for loopback handshakes: inspect WebSockets to 127.0.0.1; `recordsHandshakeHeaders` validates each request. */
const LOOPBACK_SOCKETS = ["ws://127.0.0.1:*/*"];
/** Maximum wait for the Local owner session (Host daemon serving + cookie exchange). */
const OWNER_TIMEOUT_MS = 20_000;

export class TerminalRecords {
  readonly #options: TerminalRecordsOptions;

  constructor(options: TerminalRecordsOptions) {
    this.#options = options;
  }

  /** Loopback handshake in the workbench session: inject cookie for requests from the current window to the current Host daemon data channel; cancel all others. */
  install(session: Session): void {
    session.webRequest.onBeforeSendHeaders({ urls: LOOPBACK_SOCKETS }, (details, callback) => {
      const current = this.#options.window();
      if (!current || current.lifetime.aborted || details.webContentsId !== current.contents.id) {
        callback({ cancel: true });
        return;
      }
      const signal = AbortSignal.any([current.lifetime, AbortSignal.timeout(OWNER_TIMEOUT_MS)]);
      const url = new URL(details.url);
      if (isWorkspaceServiceSocket(url, this.#options.service())) {
        callback({});
        return;
      }
      if (!isStreamChannelPath(url.pathname)) {
        // Not a stream channel handshake: only a Relay socket to the discovered loopback Relay may pass, unchanged.
        this.#options.relay().then(
          (relay) => callback(isRelaySocket(details.url, relay) ? {} : { cancel: true }),
          () => callback({ cancel: true }),
        );
        return;
      }
      current.owner.owner(signal).then(
        (owner) => {
          const requestHeaders = recordsHandshakeHeaders(details, owner);
          callback(requestHeaders ? { requestHeaders } : { cancel: true });
        },
        () => callback({ cancel: true }),
      );
    });
  }

  /** Transfer a managed carrier or describe the authenticated loopback carrier for a CLI Host daemon. */
  async connectSecureChannel(current: RecordsWindow, request: string): Promise<void> {
    const deliver = (
      link:
        | { kind: "port" | "unavailable" | "update-required" }
        | { kind: "websocket"; origin: string },
      ports: MessagePortMain[] = [],
    ) => {
      if (current.contents.isDestroyed() || current.lifetime.aborted)
        for (const port of ports) port.close();
      else current.contents.postMessage(secureChannels.link, { request, link }, ports);
    };
    const signal = AbortSignal.any([current.lifetime, AbortSignal.timeout(OWNER_TIMEOUT_MS)]);
    if (this.#options.openUnixMux) {
      const { port1, port2 } = new MessageChannelMain();
      try {
        if (await this.#options.openUnixMux(port1, current.lifetime)) {
          deliver({ kind: "port" }, [port2]);
          return;
        }
      } catch (error) {
        if (!signal.aborted) console.error(error);
      }
      port1.close();
      port2.close();
      deliver({ kind: "unavailable" });
      return;
    }
    try {
      const owner = await current.owner.owner(signal);
      const { port1, port2 } = new MessageChannelMain();
      if (this.#options.openHostedSecureChannel?.(port1, owner.cookie)) {
        deliver({ kind: "port" }, [port2]);
        return;
      }
      port1.close();
      port2.close();
      if (await current.owner.hasSecureChannel(owner, signal))
        deliver({ kind: "websocket", origin: owner.origin.origin });
      else deliver({ kind: "update-required" });
    } catch (error) {
      if (!signal.aborted) console.error(error);
      deliver({ kind: "unavailable" });
    }
  }

  /** Reply to the window with a data channel (port or loopback URL); delivered to the page via preload. */
  async connect(current: RecordsWindow): Promise<void> {
    if (this.#options.openUnixRecords) {
      const deliver = (offer: RecordLinkOffer, ports: MessagePortMain[] = []) => {
        if (!current.contents.isDestroyed())
          current.contents.postMessage(terminalRecordsChannels.link, offer, ports);
      };
      const { port1, port2 } = new MessageChannelMain();
      try {
        if (await this.#options.openUnixRecords(port1, current.lifetime)) {
          deliver({ kind: "port" }, [port2]);
          return;
        }
      } catch (error: unknown) {
        if (!current.lifetime.aborted) console.error(error);
      }
      port1.close();
      port2.close();
      deliver({ kind: "unavailable" });
      return;
    }
    return this.#connectStream(
      current,
      terminalRecordsChannels.link,
      TERMINAL_RECORDS_PATH,
      (port, cookie) => this.#options.openHosted(port, cookie),
    );
  }

  /** Reply to the window with a Files channel (port or loopback URL); delivered to the page via preload. */
  async connectFiles(current: RecordsWindow): Promise<void> {
    return this.#connectStream(current, filesChannels.link, FILES_CHANNEL_PATH, (port, cookie) =>
      this.#options.openHostedFiles(port, cookie),
    );
  }

  /** Reply to the window with a Chat channel (port or loopback URL); delivered to the page via preload. */
  async connectConversations(current: RecordsWindow): Promise<void> {
    return this.#connectStream(
      current,
      conversationsChannels.link,
      CONVERSATIONS_CHANNEL_PATH,
      (port, cookie) => this.#options.openHostedConversations(port, cookie),
    );
  }

  async #connectStream(
    current: RecordsWindow,
    linkChannel: string,
    wsPath: string,
    openHosted: (port: MessagePortMain, cookie: string) => boolean,
  ): Promise<void> {
    const deliver = (offer: RecordLinkOffer, ports: MessagePortMain[] = []) => {
      if (!current.contents.isDestroyed()) current.contents.postMessage(linkChannel, offer, ports);
    };
    let owner: Awaited<ReturnType<OwnerSession["owner"]>>;
    try {
      owner = await current.owner.owner(
        AbortSignal.any([current.lifetime, AbortSignal.timeout(OWNER_TIMEOUT_MS)]),
      );
    } catch (error: unknown) {
      if (!current.lifetime.aborted) console.error(error);
      deliver({ kind: "unavailable" });
      return;
    }
    const { port1, port2 } = new MessageChannelMain();
    if (openHosted(port1, owner.cookie)) {
      deliver({ kind: "port" }, [port2]);
      return;
    }
    port1.close();
    port2.close();
    const url = new URL(wsPath, owner.origin);
    url.protocol = "ws:";
    deliver({ kind: "websocket", url: url.href });
  }
}
