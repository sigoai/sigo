import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadRelayIdentity, readEnvironmentChannelKeys } from "@sigo/environment/server";
import type { ChannelKeyCertificate } from "@sigo/relay/contract";
import {
  createMemoryCarrierPair,
  openInitiator,
  type DeviceSigner,
  type Session,
  type Carrier,
  type EarlyIntent,
} from "@sigo/secure-channel";

import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";

export const encode = (data: object): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(JSON.stringify(data));

export const decode = (bytes: Uint8Array | undefined): unknown =>
  bytes && JSON.parse(new TextDecoder().decode(bytes));

let root: string;

let host: HostDaemon | undefined;

export const cleanup: (() => void | Promise<void>)[] = [];

export async function resetFixture(): Promise<void> {
  await host?.stop();
  host = undefined;
  for (const stop of cleanup.splice(0).toReversed()) await stop();
  rmSync(root, {
    force: true,
    recursive: true,
  });
}

interface ConnectOptions {
  earlyData?: EarlyIntent;
  leg?: (client: Carrier, server: Carrier) => [Carrier, Carrier];
}

interface SecureChannelFixture {
  directory: string;
  running: HostDaemon;
  environmentId: string;
  identityPin: string;
  certificate: ChannelKeyCertificate;
  connect(device: DeviceSigner, options?: ConnectOptions): ReturnType<typeof openInitiator>;
  open(client: Carrier, device: DeviceSigner): ReturnType<typeof openInitiator>;
  localCookie(): Promise<{ url: URL; cookie: string }>;
  local(path: string): Promise<{ status: number; body: unknown }>;
}

export async function fixture(
  options: {
    core?: boolean;
    terminals?: number;
  } = {},
): Promise<SecureChannelFixture> {
  root = mkdtempSync(join(tmpdir(), "sigo-channel-"));
  const directory = join(root, "state");
  const webAssets = join(root, "web");
  mkdirSync(webAssets);
  writeFileSync(join(webAssets, "index.html"), "<!doctype html><html></html>");
  const corePath = join(root, "core.sock");
  if (options.core) await coreFixture(corePath, options.terminals);
  const started = await startHostDaemon({
    host: "cli",
    stateDirectory: directory,
    coreSockets: [corePath],
    port: 0,
    webAssets,
  });
  if (started.kind !== "started") throw new Error("Host daemon did not start.");
  const running = started.hostDaemon;
  host = running;
  const identity = await loadRelayIdentity(directory);
  const environmentId = running.environmentId;
  const { current } = await readEnvironmentChannelKeys({
    directory,
    identity,
    environmentId,
  });
  async function localCookie() {
    const url = running.localWorkbenchUrl();
    const response = await fetch(new URL("/api/local/session", url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: url.origin,
      },
      body: JSON.stringify({
        token: url.searchParams.get("token"),
      }),
    });
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    if (!cookie) throw new Error("Local owner did not receive a cookie.");
    return {
      url,
      cookie,
    };
  }
  return {
    directory,
    running,
    environmentId,
    identityPin: identity.publicKey,
    certificate: current.certificate,
    async connect(device: DeviceSigner, options: ConnectOptions = {}) {
      const pair = createMemoryCarrierPair();
      const [client, server] = options.leg ? options.leg(...pair) : pair;
      void running.acceptChannel(server, new AbortController().signal);
      return openInitiator(client, {
        environmentKey: {
          publicKey: current.publicKey,
          environmentId,
        },
        device,
        requestCertificateRefresh: true,
        ...(options.earlyData && {
          earlyData: options.earlyData,
        }),
      });
    },
    open(client: Carrier, device: DeviceSigner) {
      return openInitiator(client, {
        environmentKey: {
          publicKey: current.publicKey,
          environmentId,
        },
        device,
        requestCertificateRefresh: true,
      });
    },
    localCookie,
    async local(path: string) {
      const { url, cookie } = await localCookie();
      const reply = await fetch(new URL(path, url), {
        method: "POST",
        headers: {
          cookie,
          origin: url.origin,
        },
      });
      const body: unknown = await reply.json();
      return {
        status: reply.status,
        body,
      };
    },
  };
}

export async function deviceSigner(): Promise<DeviceSigner> {
  const keys = await crypto.subtle.generateKey(
    {
      name: "ECDSA",
      namedCurve: "P-256",
    },
    true,
    ["sign", "verify"],
  );
  return {
    publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)),
    async sign(bytes) {
      return new Uint8Array(
        await crypto.subtle.sign(
          {
            name: "ECDSA",
            hash: "SHA-256",
          },
          keys.privateKey,
          bytes,
        ),
      );
    },
  };
}

export async function request(
  session: Session,
  path: string,
  body: object = {},
): Promise<{ headers: unknown; body: unknown }> {
  const stream = session.openStream({
    priority: "control",
    metadata: encode({
      path,
    }),
  });
  await stream.send(encode(body));
  stream.close();
  const messages = stream.messages[Symbol.asyncIterator]();
  return {
    headers: decode((await messages.next()).value),
    body: decode((await messages.next()).value),
  };
}

async function coreFixture(path: string, count = 0) {
  const terminals = Array.from(
    {
      length: count,
    },
    (_, index) => ({
      address: `t${index}`,
      name: `Terminal ${index} ${"with a longer name ".repeat(5)}`,
      state: "live",
      foreground: {
        cwd: "/fixture",
      },
    }),
  );
  const sockets = new Set<Socket>();
  const listener = createNetServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    let pending = "";
    socket.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const call: {
          id: number;
          method: string;
        } = JSON.parse(line);
        const result =
          call.method === "hello"
            ? {
                generation: 1,
                framed: false,
                core: {
                  id: "secure-channel-core",
                },
              }
            : {
                terminals,
                seq: 0,
                channel: null,
              };
        socket.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: call.id,
            result,
          }) + "\n",
        );
      }
    });
  });
  listener.listen(path);
  await once(listener, "listening");
  cleanup.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  });
}
