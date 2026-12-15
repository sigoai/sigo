import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalOwnerAuth } from "@sigo/access/server";
import { createDaemonRpcServer, EnvironmentService } from "@sigo/daemon-protocol";
import { LOCAL_CHANNEL_PATH } from "@sigo/relay/contract";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { afterEach, expect, test } from "vitest";

import {
  HostDaemonClient,
  HostDaemonUnavailable,
  findServingHostDaemon,
} from "../src/host-daemon-client.ts";

// Desktop main process forwards to Host daemon over loopback (ADR-0014). Here we spin up a minimal
// "Host daemon" with real LocalOwnerAuth: `/api/local/session` redeems tokens, `/api/echo` only
// accepts the Local owner cookie, and `/api/stream` is an open-ended stream. Assertions check the
// responses seen by the forwarder and connections seen by the server, without reading client internals.

interface FakeHostDaemon {
  server: Server;
  origin: string;
  /** Session value for each authenticated request (in arrival order). */
  sessions: string[];
  /** Number of times stream request connections closed. */
  streamsClosed: number;
  channelChecks: string[];
}

/** Single-instance lock holder reported by the fake Host daemon (CLI sigo). */
const HOLDER = { host: "cli", pid: 4242, startedAt: 1_700_000_000_000 };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup();
});

function stateDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "sigo-host-daemon-client-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Start a Host daemon instance on `port` (0 for OS-assigned): writes fresh credentials to the state directory and invalidates old sessions. */
async function startFake(
  directory: string,
  port = 0,
  secureChannel = true,
): Promise<FakeHostDaemon> {
  const auth = new LocalOwnerAuth(directory);
  const fake: FakeHostDaemon = {
    server: createServer((request, response) => {
      if (request.url === "/api/local/session") {
        let body = "";
        request.setEncoding("utf8");
        request.on("data", (chunk: string) => (body += chunk));
        request.on("end", () => {
          const token: unknown = JSON.parse(body).token;
          const session = auth.redeem(token);
          if (!session) return response.writeHead(403).end();
          response.writeHead(200, { "Set-Cookie": auth.setCookie(session) }).end("{}");
        });
        return;
      }
      const session = auth.session(request.headers.cookie);
      if (!session || request.headers.origin !== fake.origin) {
        request.resume();
        response.writeHead(403, { "Content-Type": "application/json" });
        return response.end(JSON.stringify({ error: "local_owner_required" }));
      }
      if (request.url === LOCAL_CHANNEL_PATH) {
        fake.channelChecks.push(session);
        request.resume();
        return response.writeHead(secureChannel ? 204 : 404).end();
      }
      fake.sessions.push(session);
      if (request.url === "/api/companion") {
        request.resume();
        response.writeHead(200, { "Content-Type": "application/json" });
        return response.end(JSON.stringify(HOLDER));
      }
      if (request.url === "/api/stream") {
        response.writeHead(200, { "Content-Type": "application/x-ndjson" });
        response.write("first\n");
        response.once("close", () => fake.streamsClosed++);
        return;
      }
      request.pipe(response);
    }),
    origin: "",
    sessions: [],
    streamsClosed: 0,
    channelChecks: [],
  };
  fake.server.listen(port, "127.0.0.1");
  await once(fake.server, "listening");
  const address = fake.server.address();
  if (!address || typeof address === "string") throw new Error("没有监听地址。");
  fake.origin = `http://127.0.0.1:${address.port}`;
  auth.publish(new URL(fake.origin));
  cleanups.push(() => fake.server.close());
  return fake;
}

async function stopFake(fake: FakeHostDaemon) {
  fake.server.closeAllConnections();
  fake.server.close();
  await once(fake.server, "close");
}

function echo(client: ReturnType<HostDaemonClient["session"]>, text: string) {
  return client.fetch({
    method: "POST",
    path: "/api/echo",
    contentType: "text/plain",
    body: new TextEncoder().encode(text),
    signal: AbortSignal.timeout(5_000),
  });
}

function helloCarrier() {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const ready = openLocalSession(serverCarrier, "responder").then((session) => {
    const rpc = createDaemonRpcServer(session);
    rpc.handleUnary(EnvironmentService.method.hello, () => ({
      protocolVersion: 1,
      appVersion: "1.0.0",
      features: [],
      daemon: {
        environmentId: "env-fake",
        appVersion: "1.0.0",
        protocolVersions: [1],
        features: [],
        pid: HOLDER.pid,
        startedAtMs: HOLDER.startedAt,
        host: HOLDER.host,
      },
      degraded: [],
    }));
    return session;
  });
  cleanups.push(() => {
    void ready.then((session) => session.close());
  });
  return clientCarrier;
}

function loopbackClient(
  directory: string,
  extra?: Partial<ConstructorParameters<typeof HostDaemonClient>[0]>,
) {
  const client = new HostDaemonClient({
    stateDirectory: directory,
    openProtoCarrier: () => helloCarrier(),
    ...extra,
  });
  cleanups.push(() => client.close());
  return client;
}

test("每个会话各兑换一次本机主人 cookie，之后的请求复用它", async () => {
  const directory = stateDirectory();
  const fake = await startFake(directory);
  const client = loopbackClient(directory);
  const window = client.session();
  const host = client.session();
  for (const [session, text] of [
    [window, "a"],
    [window, "b"],
    [host, "c"],
  ] as const) {
    const reply = await echo(session, text);
    expect({ status: reply.status, body: await reply.text() }).toEqual({ status: 200, body: text });
  }
  const [first, second, third] = fake.sessions;
  expect(first).toBe(second);
  expect(third).not.toBe(first);
  expect(fake.channelChecks).toEqual([]);
});

test.each([false, true])(
  "refreshes a stream offer after holder replacement with reused port %s",
  async (reusePort) => {
    const directory = stateDirectory();
    const before = await startFake(directory);
    const window = loopbackClient(directory).session();
    const offer = () => window.owner(AbortSignal.timeout(5_000));
    const original = await offer();
    expect(await offer()).toEqual(original);
    expect(before.channelChecks).toHaveLength(0);

    await stopFake(before);
    const after = await startFake(directory, reusePort ? Number(original.origin.port) : 0);
    const replacement = await offer();
    expect(replacement.origin.origin).toBe(after.origin);
    expect(replacement.cookie === original.cookie).toBe(false);
    expect(await offer()).toEqual(replacement);
    expect(after.channelChecks).toHaveLength(0);
  },
);

test("retries a refused connection after the Host daemon restarts on a different port", async () => {
  const directory = stateDirectory();
  const before = await startFake(directory);
  const client = loopbackClient(directory);
  const window = client.session();
  expect((await echo(window, "x")).status).toBe(200);
  await stopFake(before);
  const after = await startFake(directory);
  const reply = await echo(window, "y");
  expect({ status: reply.status, body: await reply.text() }).toEqual({ status: 200, body: "y" });
  expect(after.sessions).toHaveLength(1);
});

test("exchanges credentials again after a same-port restart and sends the request once", async () => {
  const directory = stateDirectory();
  const before = await startFake(directory);
  const port = Number(new URL(before.origin).port);
  const client = loopbackClient(directory);
  const window = client.session();
  expect((await echo(window, "x")).status).toBe(200);
  await stopFake(before);
  const after = await startFake(directory, port);
  const reply = await echo(window, "y");
  expect({ status: reply.status, body: await reply.text() }).toEqual({ status: 200, body: "y" });
  expect(after.sessions).toHaveLength(1);
});

test("调用方取消回复流体：loopback 连接断开，服务端的流随之结束", async () => {
  const directory = stateDirectory();
  const fake = await startFake(directory);
  const window = loopbackClient(directory).session();
  const reply = await window.fetch({
    method: "POST",
    path: "/api/stream",
    signal: new AbortController().signal,
  });
  const reader = reply.body!.pipeThrough(new TextDecoderStream()).getReader();
  expect((await reader.read()).value).toBe("first\n");
  await reader.cancel();
  await expect.poll(() => fake.streamsClosed).toBe(1);
});

test("returns unavailable without sending a request when the Host daemon or credentials are missing", async () => {
  const directory = stateDirectory();
  const missing = new HostDaemonClient({
    stateDirectory: directory,
    openProtoCarrier: () => {
      throw new Error("ENOENT");
    },
  }).session();
  await expect(missing.owner(AbortSignal.timeout(200))).rejects.toBeInstanceOf(
    HostDaemonUnavailable,
  );
  const waiting = new HostDaemonClient({
    stateDirectory: directory,
    whenServing: (signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      ),
  }).session();
  await expect(waiting.owner(AbortSignal.timeout(50))).rejects.toThrow("timeout");
});

test("discovers the existing holder through the Unix socket mux and returns none when unreachable", async () => {
  const directory = stateDirectory();
  expect(await findServingHostDaemon(directory, AbortSignal.timeout(300))).toBeUndefined();

  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const ready = openLocalSession(serverCarrier, "responder").then((session) => {
    const rpc = createDaemonRpcServer(session);
    rpc.handleUnary(EnvironmentService.method.hello, () => ({
      protocolVersion: 1,
      appVersion: "1.0.0",
      features: [],
      daemon: {
        environmentId: "env-holder",
        appVersion: "1.0.0",
        protocolVersions: [1],
        features: [],
        pid: HOLDER.pid,
        startedAtMs: HOLDER.startedAt,
        host: HOLDER.host,
      },
      degraded: [],
    }));
    rpc.handleUnary(EnvironmentService.method.status, () => ({
      daemon: {
        environmentId: "env-holder",
        appVersion: "1.0.0",
        protocolVersions: [1],
        features: [],
        pid: HOLDER.pid,
        startedAtMs: HOLDER.startedAt,
        host: HOLDER.host,
      },
      linkState: "not_linked",
      trustedDevices: 0,
      degraded: [],
    }));
    return session;
  });
  try {
    expect(
      await findServingHostDaemon(
        directory,
        AbortSignal.timeout(5_000),
        "1.0.0",
        () => clientCarrier,
      ),
    ).toEqual(HOLDER);
  } finally {
    const session = await ready;
    session.close();
  }
});

test("the CLI-hosted carrier capability check distinguishes an older Host daemon", async () => {
  const directory = stateDirectory();
  const older = await startFake(directory, 0, false);
  const signal = AbortSignal.timeout(5_000);
  const session = loopbackClient(directory).session();
  expect(await session.hasSecureChannel(await session.owner(signal), signal)).toBe(false);
  await stopFake(older);
  const current = await startFake(directory);
  expect(await session.hasSecureChannel(await session.owner(signal), signal)).toBe(true);
  expect(current.channelChecks).toHaveLength(1);
});
