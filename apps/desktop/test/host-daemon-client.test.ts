import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalOwnerAuth } from "@sigo/access/server";
import {
  CoreManagementService,
  createDaemonRpcServer,
  EnvironmentService,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { afterEach, expect, test } from "vitest";

import {
  HostDaemonClient,
  HostDaemonUnavailable,
  findServingHostDaemon,
} from "../src/host-daemon-client.ts";

interface FakeLoopbackAuthServer {
  server: Server;
  origin: string;
}

/** Single-instance lock holder reported by the mock Host daemon (CLI sigo). */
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

/** Start a minimal loopback token-redemption endpoint for `OwnerSession.owner()` stream cookie tests. */
async function startFakeAuthServer(directory: string, port = 0): Promise<FakeLoopbackAuthServer> {
  const auth = new LocalOwnerAuth(directory);
  const fake: FakeLoopbackAuthServer = {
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
      request.resume();
      response.writeHead(404).end();
    }),
    origin: "",
  };
  fake.server.listen(port, "127.0.0.1");
  await once(fake.server, "listening");
  const address = fake.server.address();
  if (!address || typeof address === "string") throw new Error("Missing listen address.");
  fake.origin = `http://127.0.0.1:${address.port}`;
  auth.publish(new URL(fake.origin));
  cleanups.push(() => fake.server.close());
  return fake;
}

async function stopFakeAuthServer(fake: FakeLoopbackAuthServer) {
  fake.server.closeAllConnections();
  fake.server.close();
  await once(fake.server, "close");
}

function mockProtoCarrier() {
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
    rpc.handleUnary(CoreManagementService.method.getHostDaemonStatus, () => ({
      host: HOLDER.host,
      pid: HOLDER.pid,
      startedAtMs: HOLDER.startedAt,
      appVersion: "1.0.0",
    }));
    return session;
  });
  cleanups.push(() => {
    void ready.then((session) => session.close());
  });
  return clientCarrier;
}

function protoClient(
  directory: string,
  extra?: Partial<ConstructorParameters<typeof HostDaemonClient>[0]>,
) {
  const client = new HostDaemonClient({
    stateDirectory: directory,
    openProtoCarrier: () => mockProtoCarrier(),
    ...extra,
  });
  cleanups.push(() => client.close());
  return client;
}

test("dispatches control-plane requests over the Unix socket proto mux and returns 404 for unknown routes", async () => {
  const directory = stateDirectory();
  const session = protoClient(directory).session();

  const statusReply = await session.fetch({
    method: "POST",
    path: "/api/companion",
    contentType: "application/json",
    body: new TextEncoder().encode("{}"),
    signal: AbortSignal.timeout(5_000),
  });
  expect(statusReply.status).toBe(200);
  expect(await statusReply.json()).toEqual(HOLDER);

  const unknownReply = await session.fetch({
    method: "POST",
    path: "/api/nonexistent",
    contentType: "application/json",
    body: new TextEncoder().encode("{}"),
    signal: AbortSignal.timeout(5_000),
  });
  expect(unknownReply.status).toBe(404);
  expect(await unknownReply.json()).toEqual({ error: "not_found" });
});

test.each([false, true])(
  "refreshes a stream offer after holder replacement with reused port %s",
  async (reusePort) => {
    const directory = stateDirectory();
    const before = await startFakeAuthServer(directory);
    const window = protoClient(directory).session();
    const offer = () => window.owner(AbortSignal.timeout(5_000));
    const original = await offer();
    expect(await offer()).toEqual(original);

    await stopFakeAuthServer(before);
    const after = await startFakeAuthServer(
      directory,
      reusePort ? Number(original.origin.port) : 0,
    );
    const replacement = await offer();
    expect(replacement.origin.origin).toBe(after.origin);
    expect(replacement.cookie === original.cookie).toBe(false);
    expect(await offer()).toEqual(replacement);
  },
);

test("returns unavailable without sending a request when the Host daemon or credentials are missing", async () => {
  const directory = stateDirectory();
  const missingClient = new HostDaemonClient({
    stateDirectory: directory,
    openProtoCarrier: () => {
      throw new Error("ENOENT");
    },
  });
  const missing = missingClient.session();
  await expect(missing.owner(AbortSignal.timeout(200))).rejects.toBeInstanceOf(
    HostDaemonUnavailable,
  );
  await expect(
    missing.fetch({
      method: "POST",
      path: "/api/companion",
      signal: AbortSignal.timeout(100),
    }),
  ).rejects.toThrow(/aborted|timed out|timeout/i);
  missingClient.close();
  await expect(
    missing.fetch({
      method: "POST",
      path: "/api/companion",
      signal: AbortSignal.timeout(200),
    }),
  ).rejects.toBeInstanceOf(HostDaemonUnavailable);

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
