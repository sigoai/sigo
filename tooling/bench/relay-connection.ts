import { z } from "zod";

import { expectOk, readJson, type EnvironmentPost } from "#test-fixtures/access-client";
import { issueLocalOwnerToken, readLocalCredential } from "#test-fixtures/access-server";
import { AccountApi } from "#test-fixtures/accounts-client";
import {
  TERMINAL_RECORDS_PATH,
  TERMINAL_RECORDS_PROTOCOL,
  terminalDirectorySchema,
} from "#test-fixtures/terminals-contract";

import { beginGrantEnrollment } from "../../contexts/environment/src/client/device-enrollment.ts";
import {
  createCertifiedChannelConnector,
  openChannelStream,
  openRelayCarrier,
  readChannelStream,
} from "../../contexts/relay/src/channel-client.ts";
import { createDevice, type TestDevice } from "../tests/environment-client.ts";

/** Terminal records channel (ADR-0028): downstream record bytes (chunks are not record-aligned) and upstream messages. */
export interface RecordsLink {
  chunks: AsyncIterable<Uint8Array>;
  send(message: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): void;
}

export interface Connection {
  post: EnvironmentPost;
  /** Open the terminal records channel (via Relay or loopback WebSocket). */
  records(signal: AbortSignal): Promise<RecordsLink>;
}

// Node's WebSocket supports headers; the DOM constructor type only declares protocols.
const Socket = WebSocket as unknown as new (
  url: URL,
  options: { protocols: string[]; headers: Record<string, string> },
) => WebSocket;

/** `relay` is the Relay origin from the Service's discovery document (ADR-0040); Account calls stay on `account.service`. */
export function relayClient(
  account: AccountApi,
  target: { relay: URL; environmentId: string; pin: string; webOrigin: string },
) {
  return async (device: TestDevice, signal: AbortSignal, requireGrant: boolean) => {
    const credential = await account.readAccountToken(signal);
    const directory = await account.readEnvironments(signal);
    const certificate = directory.environments.find(
      ({ id }) => id === target.environmentId,
    )?.channelKeyCertificate;
    if (!certificate) throw new Error("Missing Environment channel certificate.");
    let requestedGrant = false;
    const connect = createCertifiedChannelConnector({
      environmentId: target.environmentId,
      identityPin: target.pin,
      certificate,
      device,
      carrier(active) {
        return openRelayCarrier(
          target.relay,
          target.environmentId,
          credential,
          active,
          (url, protocols) => new Socket(url, { protocols, headers: { Origin: target.webOrigin } }),
        ).carrier;
      },
      ...(requireGrant && {
        enrollment: (active: AbortSignal) =>
          beginGrantEnrollment(
            {
              key: device.key,
              pin: target.pin,
              async sha256(bytes) {
                return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
              },
              async issueGrant(key, grantSignal) {
                requestedGrant = true;
                return account.requestBootstrapGrant(target.environmentId, key, grantSignal);
              },
              label: { name: "Sigo relay benchmark", kind: "computer" },
            },
            active,
          ),
      }),
    });
    const { session, approval } = await connect(undefined, signal);
    await approval;
    if (requireGrant && !requestedGrant)
      throw new Error("First connection did not request a grant.");
    return {
      async post(path, body, requestSignal) {
        const stream = await openChannelStream(
          session,
          path,
          { priority: "control" },
          {
            method: "POST",
            body,
          },
          requestSignal,
        );
        const reply = await readChannelStream(stream);
        return {
          status: reply.head.status,
          async *chunks() {
            try {
              yield* reply.body;
            } finally {
              stream.reset();
            }
          },
          async discard() {
            stream.reset();
          },
        };
      },
      async records(recordsSignal) {
        const stream = await openChannelStream(
          session,
          TERMINAL_RECORDS_PATH,
          {
            priority: "interactive-terminal",
          },
          { method: "UPGRADE" },
          recordsSignal,
        );
        const reply = await readChannelStream(stream);
        if (reply.head.status !== 200) {
          stream.reset();
          throw new Error(`Could not open remote terminal records (HTTP ${reply.head.status}).`);
        }
        return {
          chunks: reply.body,
          send: (message) => stream.send(message),
          close: () => stream.reset(),
        };
      },
    } satisfies Connection;
  };
}

export async function loopbackClient(
  origin: string,
  directory: string,
  signal: AbortSignal,
): Promise<Connection> {
  const credential = readLocalCredential(directory);
  if (!credential) throw new Error("The isolated Host daemon has no local credential.");
  const session = await fetch(new URL("/api/local/session", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
    signal,
  });
  const cookie = session.headers.getSetCookie()[0]?.split(";")[0];
  await session.body?.cancel();
  if (!session.ok || !cookie) throw new Error(`本机会话兑换失败（HTTP ${session.status}）。`);
  return {
    records: (recordsSignal) => loopbackRecords(origin, cookie, recordsSignal),
    post: async (path, body, requestSignal) => {
      const response = await fetch(new URL(path, origin), {
        method: "POST",
        headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: requestSignal,
      });
      return {
        status: response.status,
        async *chunks() {
          if (!response.body) return;
          const reader = response.body.getReader();
          try {
            while (true) {
              const next = await reader.read();
              if (next.done) return;
              yield next.value;
            }
          } finally {
            try {
              await reader.cancel();
            } finally {
              reader.releaseLock();
            }
          }
        },
        discard: async () => response.body?.cancel(),
      };
    },
  };
}

/** Loopback records channel: handshakes with the local owner cookie and queues incoming messages for the reader. */
async function loopbackRecords(
  origin: string,
  cookie: string,
  signal: AbortSignal,
): Promise<RecordsLink> {
  const url = new URL(TERMINAL_RECORDS_PATH, origin);
  url.protocol = "ws:";
  const socket = new Socket(url, {
    protocols: [TERMINAL_RECORDS_PROTOCOL],
    headers: { Origin: origin, Cookie: cookie },
  });
  socket.binaryType = "arraybuffer";
  const queue: Uint8Array[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  const notify = () => {
    wake?.();
    wake = undefined;
  };
  socket.addEventListener("message", ({ data }) => {
    if (data instanceof ArrayBuffer) queue.push(new Uint8Array(data));
    notify();
  });
  socket.addEventListener("close", () => {
    ended = true;
    notify();
  });
  const close = () => socket.close();
  signal.addEventListener("abort", close, { once: true });
  const opened = await new Promise<boolean>((resolve) => {
    socket.addEventListener("open", () => resolve(true), { once: true });
    socket.addEventListener("close", () => resolve(false), { once: true });
  });
  if (!opened) throw new Error("本机数据通道握手被拒。");
  return {
    chunks: (async function* () {
      while (true) {
        const next = queue.shift();
        if (next) yield next;
        else if (ended) return;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    })(),
    send(message) {
      if (socket.readyState !== WebSocket.OPEN)
        return Promise.reject(new Error("数据通道已关闭。"));
      socket.send(message);
      return Promise.resolve();
    },
    close,
  };
}

export const newDevice = createDevice;

export const probeNameSchema = z.string().regex(/^sigo-bench-[0-9a-f]{12}$/);

export async function findProbe(connection: Connection, name: string, signal: AbortSignal) {
  const directory = terminalDirectorySchema.parse(
    await readJson(await expectOk(await connection.post("/api/terminals", {}, signal))),
  );
  const matches = directory.cores.flatMap(({ coreId, terminals }) =>
    terminals
      .filter((terminal) => terminal.state === "live" && terminal.name === name)
      .map(({ address }) => ({ coreId, address, environmentId: directory.environmentId })),
  );
  if (matches.length !== 1 || !matches[0]) throw new Error(`需要唯一的运行中基准探针：${name}`);
  return matches[0];
}
