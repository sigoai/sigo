// The Host daemon side of the Relay control socket, written out from the protocol instead of reusing the implementation.
import assert from "node:assert/strict";
import { sign } from "node:crypto";

import type { TestEnvironment } from "./environments.ts";
import type { TestService } from "./service.ts";

const WEB = "https://web.test";
export const RELAY_PROTOCOL = "sigo-v2";

/** Challenge signature payload written as a literal per spec rather than reusing the implementation. */
export function answer(
  environment: TestEnvironment,
  nonce: string,
  signer = environment.signingKey,
) {
  return sign("sha256", Buffer.from(`Sigo relay v2 host\0${environment.id}\0${nonce}`), {
    key: signer,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
}

export interface Socket {
  messages: string[];
  closed: Promise<{ code: number; reason: string }>;
  next(): Promise<string>;
  send(message: string | Uint8Array<ArrayBuffer>): void;
  close(): void;
}

export async function openSocket(
  service: TestService,
  path: string,
  protocols: string[],
): Promise<{ status: number; socket?: Socket }> {
  const response = await service.dispatchRelay(path, {
    headers: {
      Upgrade: "websocket",
      "Sec-WebSocket-Protocol": protocols.join(", "),
      Origin: WEB,
    },
  });
  const ws = response.webSocket;
  if (response.status !== 101 || !ws) return { status: response.status };
  const messages: string[] = [];
  const waiters: ((message: string) => void)[] = [];
  ws.addEventListener("message", ({ data }) => {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data);
    const waiter = waiters.shift();
    if (waiter) waiter(text);
    else messages.push(text);
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.addEventListener("close", ({ code, reason }) => resolve({ code, reason })),
  );
  ws.accept();
  return {
    status: 101,
    socket: {
      messages,
      closed,
      next: () => {
        const queued = messages.shift();
        if (queued !== undefined) return Promise.resolve(queued);
        return new Promise((resolve) => waiters.push(resolve));
      },
      send: (message) => ws.send(message),
      close: () => ws.close(1000),
    },
  };
}

export function hostDaemonPath(environment: TestEnvironment, key = environment.publicKey) {
  return `/v2/environments/${environment.id}/host?key=${key}`;
}

/** Full connect: read challenge, sign it, and wait for Relay confirmation. */
export async function connect(service: TestService, environment: TestEnvironment) {
  const { status, socket } = await openSocket(service, hostDaemonPath(environment), [
    RELAY_PROTOCOL,
  ]);
  assert.equal(status, 101);
  assert.ok(socket);
  const challenge = await socket.next();
  assert.match(challenge, /^challenge [A-Za-z0-9_-]{43}$/);
  socket.send("proof " + answer(environment, challenge.slice("challenge ".length)));
  assert.equal(await socket.next(), "ready");
  return socket;
}
