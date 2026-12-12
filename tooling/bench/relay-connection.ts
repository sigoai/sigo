import { z } from "zod";

import {
  expectOk,
  joinEnvironment,
  proveDevice,
  readJson,
  type DeviceSigner,
  type EnvironmentPost,
  type JoinOptions,
} from "#test-fixtures/access-client";
import { type ProofPurpose } from "#test-fixtures/access-contract";
import { issueLocalOwnerToken, readLocalCredential } from "#test-fixtures/access-server";
import { AccountApi, AccountSessionExpired, GrantRefused } from "#test-fixtures/accounts-client";
import { openStreamThroughRelay, requestThroughRelay } from "#test-fixtures/relay-client";
import {
  TERMINAL_RECORDS_PATH,
  TERMINAL_RECORDS_PROTOCOL,
  terminalDirectorySchema,
} from "#test-fixtures/terminals-contract";

import { createDevice } from "../tests/environment-client.ts";

/** Terminal records channel (ADR-0028): downstream record bytes (chunks are not record-aligned) and upstream messages. */
export interface RecordsLink {
  chunks: AsyncIterable<Uint8Array>;
  send(message: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): void;
}

export interface Connection {
  post: EnvironmentPost;
  proof(purpose: ProofPurpose, signal: AbortSignal): Promise<object>;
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
  return async (device: DeviceSigner, signal: AbortSignal, requireGrant: boolean) => {
    const credential = await account.readAccountToken(signal);
    let session: string | null = null;
    const tunnel = {
      relay: target.relay,
      environmentId: target.environmentId,
      pin: target.pin,
      credential,
      openSocket: (url: URL, protocols: string[]) =>
        new Socket(url, { protocols, headers: { Origin: target.webOrigin } }),
    };
    const post: EnvironmentPost = async (path, body, requestSignal) => {
      const response = await requestThroughRelay(
        tunnel,
        { path, body: JSON.stringify(body), session },
        requestSignal,
      );
      if (response.head.session !== undefined) session = response.head.session;
      return {
        status: response.head.status,
        chunks: () => response.body,
        discard: async () => response.close(),
      };
    };
    let requestedGrant = false;
    const options: JoinOptions = {
      sha256: async (bytes) =>
        new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
      async issueGrant(key, grantSignal) {
        if (!requireGrant) throw new Error("凭同一设备钥重连时意外需要 grant。");
        requestedGrant = true;
        return account.requestBootstrapGrant(target.environmentId, key, grantSignal);
      },
      refusesGrant: (error) =>
        error instanceof GrantRefused || error instanceof AccountSessionExpired,
      pin: async () => target.pin,
      label: { name: "Sigo relay benchmark", kind: "computer" },
    };
    await joinEnvironment(post, device, signal, options);
    if (requireGrant && !requestedGrant) throw new Error("首次接入未经过 grant。");
    return {
      post,
      proof: (purpose, proofSignal) => proveDevice(post, device, purpose, proofSignal),
      async records(recordsSignal) {
        const proof = await proveDevice(post, device, "observe", recordsSignal);
        const records = await openStreamThroughRelay(
          tunnel,
          { path: TERMINAL_RECORDS_PATH, body: JSON.stringify(proof), session },
          recordsSignal,
        );
        if (records.head.status !== 200) {
          records.close();
          throw new Error(`经中继打不开数据通道（HTTP ${records.head.status}）。`);
        }
        return {
          chunks: records.body,
          send: (message) => records.send(message),
          close: () => records.close(),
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
    proof: async () => ({}),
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
  const proof = await connection.proof("directory", signal);
  const directory = terminalDirectorySchema.parse(
    await readJson(await expectOk(await connection.post("/api/terminals", proof, signal))),
  );
  const matches = directory.cores.flatMap(({ coreId, terminals }) =>
    terminals
      .filter((terminal) => terminal.state === "live" && terminal.name === name)
      .map(({ address }) => ({ coreId, address, environmentId: directory.environmentId })),
  );
  if (matches.length !== 1 || !matches[0]) throw new Error(`需要唯一的运行中基准探针：${name}`);
  return matches[0];
}
