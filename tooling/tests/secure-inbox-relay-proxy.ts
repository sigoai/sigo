import { once } from "node:events";
import { connect, createServer, type Socket } from "node:net";

import type { BrowserContext, Page } from "@playwright/test";
import { z } from "zod";

interface Flight {
  browser: Socket;
  host: Socket;
  environmentId: string;
  fromBrowser: number;
  toBrowser: number;
  held: Buffer[];
  firstFlight?: Buffer;
  retainHost?: boolean;
}

const delimiter = Buffer.from("\r\n\r\n");

/** Inspect complete WebSocket frame headers only, keeping Noise payloads opaque. */
function frames(visit: (frame: Buffer, binary: boolean) => void) {
  let pending: Buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const header = pending[1] ?? 0;
      const size = header & 127;
      const extended = size === 126 ? 2 : size === 127 ? 8 : 0;
      const offset = 2 + extended + (header & 128 ? 4 : 0);
      if (pending.length < offset) return;
      const length =
        extended === 2
          ? pending.readUInt16BE(2)
          : extended === 8
            ? Number(pending.readBigUInt64BE(2))
            : size;
      if (pending.length < offset + length) return;
      visit(pending.subarray(0, offset + length), ((pending[0] ?? 0) & 15) === 2);
      pending = pending.subarray(offset + length);
    }
  };
}

export async function shapeSecureInboxRelay(
  relay: URL,
  delayMs: number,
  capture = false,
  fault?: { clientFirstFrame: Buffer } | { corruptServerFirstFrame: true },
) {
  const captured: Buffer[] = [];
  const sockets = new Set<Socket>();
  const flights: Flight[] = [];
  let blocked = false;
  let hold = false;
  let holdReplies = false;
  function write(socket: Socket, data: Buffer) {
    setTimeout(() => {
      if (!socket.destroyed) socket.write(data);
    }, delayMs);
  }
  const proxy = createServer((browser) => {
    const host = connect(Number(relay.port), relay.hostname);
    for (const socket of [browser, host]) {
      socket.setNoDelay(true);
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => sockets.delete(socket));
    }
    let flight: Flight | undefined;
    browser.once("close", () => {
      if (!flight?.retainHost) host.destroy();
    });
    host.once("close", () => browser.destroy());
    let request: Buffer = Buffer.alloc(0);
    function upgrade(chunk: Buffer) {
      request = Buffer.concat([request, chunk]);
      const end = request.indexOf(delimiter);
      if (end < 0) return;
      browser.off("data", upgrade);
      const target = /^GET \/v2\/environments\/([^/]+)\/client HTTP\//.exec(
        request.toString("ascii", 0, end),
      );
      if (!target?.[1]) {
        write(host, request);
        browser.on("data", (data: Buffer) => write(host, data));
        host.on("data", (data: Buffer) => write(browser, data));
        return;
      }
      if (blocked) return browser.destroy();
      const connected: Flight = {
        browser,
        host,
        environmentId: target[1],
        fromBrowser: 0,
        toBrowser: 0,
        held: [],
      };
      flight = connected;
      flights.push(connected);
      const outbound = frames((frame, binary) => {
        if (capture) captured.push(Buffer.from(frame));
        if (binary && hold && connected.fromBrowser > 0) {
          connected.held.push(frame);
          return;
        }
        if (binary && ++connected.fromBrowser === 1) {
          if (capture) connected.firstFlight = Buffer.from(frame);
          if (fault && "clientFirstFrame" in fault) return write(host, fault.clientFirstFrame);
        }
        write(host, frame);
      });
      // permessage-deflate shares one dictionary between messages, so holding a frame while later
      // ones pass would corrupt them. Without the extension, every frame stands alone.
      const head = request
        .toString("latin1", 0, end + delimiter.length)
        .replace(/\r\nSec-WebSocket-Extensions:[^\r]*/gi, "");
      write(host, Buffer.from(head, "latin1"));
      outbound(request.subarray(end + delimiter.length));
      browser.on("data", outbound);
      let firstServerFrame = true;
      const inbound = frames((frame, binary) => {
        if (binary && firstServerFrame) {
          firstServerFrame = false;
          if (fault && "corruptServerFirstFrame" in fault) {
            const changed = Buffer.from(frame);
            // Corrupt inside the payload/auth tag rather than the very last byte, which can be
            // a trailing permessage-deflate sync-flush empty-block byte (RFC 7692).
            const targetIndex = changed.length > 16 ? changed.length - 8 : changed.length - 1;
            changed[targetIndex] = (changed[targetIndex] ?? 0) ^ 1;
            return write(browser, changed);
          }
        }
        write(browser, frame);
      });
      const forward = (payload: Buffer) => {
        // Bytes held here never reach the browser: a drop loses them, as a broken network does.
        if (holdReplies) return;
        connected.toBrowser += payload.length;
        if (capture) captured.push(Buffer.from(payload));
        if (fault && "corruptServerFirstFrame" in fault) inbound(payload);
        else write(browser, payload);
      };
      let reply: Buffer | undefined = Buffer.alloc(0);
      host.on("data", (data: Buffer) => {
        if (!reply) return forward(data);
        reply = Buffer.concat([reply, data]);
        const end = reply.indexOf(delimiter);
        if (end < 0) return;
        write(browser, reply.subarray(0, end + delimiter.length));
        forward(reply.subarray(end + delimiter.length));
        reply = undefined;
      });
    }
    browser.on("data", upgrade);
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const address = proxy.address();
  if (!address || typeof address === "string") throw new Error("Relay proxy did not listen.");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    flights,
    captured,
    holdAck() {
      hold = true;
    },
    releaseAck() {
      hold = false;
      for (const flight of flights) {
        for (const frame of flight.held.splice(0)) {
          flight.fromBrowser++;
          write(flight.host, frame);
        }
      }
    },
    /** From here on the computer gets what the browser sends, and its answers are lost. Ends with `restore`. */
    loseReplies() {
      holdReplies = true;
    },
    drop(retainPreviousHost = false) {
      blocked = true;
      const previous = flights.at(-1);
      if (previous && retainPreviousHost) previous.retainHost = true;
      for (const flight of flights) {
        flight.held.length = 0;
        flight.browser.destroy();
      }
      return previous;
    },
    restore() {
      blocked = false;
      holdReplies = false;
      hold = false;
    },
    close() {
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((resolve, reject) =>
        proxy.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

export async function useRelayProxy(
  client: BrowserContext | Page,
  service: URL,
  proxy: Awaited<ReturnType<typeof shapeSecureInboxRelay>>,
) {
  await client.route(new URL("/.well-known/sigo", service).href, async (route) => {
    const response = await route.fetch();
    const metadata = z.looseObject({ relay: z.url() }).parse(await response.json());
    await route.fulfill({ response, json: { ...metadata, relay: proxy.origin } });
  });
}
