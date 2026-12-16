import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test as base, type WebSocketRoute } from "@playwright/test";

import {
  LOCAL_CHANNEL_FRAME_BYTES,
  LOCAL_CHANNEL_PATH,
} from "../../contexts/relay/src/contract.ts";
import {
  createDaemonRpcServer,
  DaemonRpcError,
  EnvironmentService,
  StatusCode,
  UPDATE_CLIENT_DOMAIN_CODE,
} from "../../packages/daemon-protocol/src/index.ts";
import { openLocalSession, type Carrier } from "../../packages/secure-channel/src/index.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";
import { isProtoTestBackend } from "./proto-backend/index.ts";

const helloPath = "/api/protocol/hello";
const protoMode = isProtoTestBackend();

function routeWebSocketCarrier(ws: WebSocketRoute): Carrier {
  type FrameListener = Parameters<Carrier["onMessage"]>[0];
  const messages = new Set<FrameListener>();
  const closures = new Set<(reason?: unknown) => void>();
  let closed = false;

  function finish(reason?: unknown) {
    if (closed) return;
    closed = true;
    for (const listener of closures) listener(reason);
    closures.clear();
    messages.clear();
    try {
      void ws.close().catch(() => {
        // Already closed by browser.
      });
    } catch {
      // Already closed by browser.
    }
  }

  ws.onMessage((data) => {
    if (closed) return;
    const raw = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
    const bytes = new Uint8Array(raw.byteLength);
    bytes.set(raw);
    for (const listener of messages) listener(bytes);
  });
  ws.onClose(() => finish());

  return {
    maxFrameSize: LOCAL_CHANNEL_FRAME_BYTES,
    async open() {},
    async writable() {},
    async send(bytes) {
      if (closed) throw new Error("Mock WebSocket closed.");
      ws.send(Buffer.from(bytes));
    },
    close: finish,
    onClose(listener) {
      if (closed) listener();
      else closures.add(listener);
      return () => closures.delete(listener);
    },
    onMessage(listener) {
      messages.add(listener);
      return () => messages.delete(listener);
    },
  };
}

const test = base.extend<{
  daemon: {
    origin: string;
    url: string;
    pid: number | undefined;
    env: NodeJS.ProcessEnv;
  };
}>({
  daemon: async ({ browserName }, use) => {
    const directory = mkdtempSync(`/tmp/sigo-hello-${browserName}-`);
    const env = {
      PATH: process.env.PATH,
      HOME: directory,
      SIGO_STATE_DIR: join(directory, "state"),
      HC_SOCKET: join(directory, "missing-core.sock"),
    };
    const daemon = runHostDaemon(env, 10_000, true);
    try {
      const origin = await daemon.origin;
      const open = runSigoCapture(env, ["open", "--print", "--json"]);
      expect(open.code).toBe(0);
      const url = new URL(JSON.parse(open.stdout).url).href;
      await use({ origin, url, pid: daemon.pid, env });
    } finally {
      await daemon.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  },
});

test("compiled daemon negotiates with the local workbench and CLI status", async ({
  daemon,
  page,
}) => {
  const status = runSigoCapture(daemon.env, ["status", "--json"]);
  expect(status.code).toBe(0);
  expect(JSON.parse(status.stdout)).toMatchObject({
    type: "status",
    holder: { host: "cli", pid: daemon.pid },
  });

  if (protoMode) {
    const httpPaths: string[] = [];
    const wsPaths: string[] = [];
    page.on("request", (request) => {
      const address = new URL(request.url());
      if (address.origin === daemon.origin && address.pathname.startsWith("/api/"))
        httpPaths.push(address.pathname);
    });
    page.on("websocket", (ws) => {
      const address = new URL(ws.url());
      wsPaths.push(address.pathname);
    });
    await page.goto(daemon.url);
    await expect(page.getByRole("region", { name: "herdr-core not found" })).toBeVisible({
      timeout: 20_000,
    });
    expect(httpPaths[0]).toBe("/api/local/session");
    expect(httpPaths).not.toContain(helloPath);
    expect(wsPaths).toContain(LOCAL_CHANNEL_PATH);
    return;
  }

  const paths: string[] = [];
  page.on("request", (request) => {
    const address = new URL(request.url());
    if (address.origin === daemon.origin && address.pathname.startsWith("/api/"))
      paths.push(address.pathname);
  });
  const hello = page.waitForResponse((response) => new URL(response.url()).pathname === helloPath);
  await page.goto(daemon.url);
  expect(await (await hello).json()).toMatchObject({
    daemon: { protocolVersion: [1] },
    result: { kind: "compatible", protocolVersion: 1, features: [] },
  });
  await expect(page.getByRole("region", { name: "herdr-core not found" })).toBeVisible();
  expect(paths).not.toContain("/api/environment/stream");
  expect(paths.slice(0, 2)).toEqual(["/api/local/session", helloPath]);
  expect(paths.filter((path) => path === helloPath)).toHaveLength(1);
});

for (const { peer, response, protoFailure, prompt } of [
  {
    peer: "an older daemon",
    response: { status: 404, json: { error: "not_found" } },
    protoFailure: () =>
      new DaemonRpcError(StatusCode.UNIMPLEMENTED, "", "Method Hello not implemented."),
    prompt: "Update the Computer service to connect from this device.",
  },
  {
    peer: "a newer daemon",
    response: {
      status: 200,
      json: {
        daemon: { protocolVersion: [2], appVersion: "2.0.0", features: [] },
        result: { kind: "incompatible", action: "update_client" },
      },
    },
    protoFailure: () =>
      new DaemonRpcError(
        StatusCode.FAILED_PRECONDITION,
        UPDATE_CLIENT_DOMAIN_CODE,
        "Update client to connect.",
        { daemon_version: "2.0.0" },
      ),
    prompt: "Reload this page to get the latest version of Sigo.",
  },
]) {
  test(`local workbench refuses ${peer} and tells the user which side to update`, async ({
    daemon,
    page,
  }) => {
    if (protoMode) {
      const seenMethods: string[] = [];
      await page.routeWebSocket(`**${LOCAL_CHANNEL_PATH}`, async (ws) => {
        const carrier = routeWebSocketCarrier(ws);
        const session = await openLocalSession(carrier, "responder");
        const server = createDaemonRpcServer(session);
        server.handleUnary(EnvironmentService.method.hello, () => {
          seenMethods.push(EnvironmentService.method.hello.path);
          throw protoFailure();
        });
      });
      const httpProcedures: string[] = [];
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (path.startsWith("/api/") && path !== "/api/local/session") httpProcedures.push(path);
      });
      await page.goto(daemon.url);
      await expect(page.getByText(prompt)).toBeVisible({ timeout: 20_000 });
      expect(seenMethods).toEqual([EnvironmentService.method.hello.path]);
      expect(httpProcedures).toEqual([]);
      return;
    }

    await page.route(`**${helloPath}`, (route) => route.fulfill(response));
    const procedures: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/") && path !== helloPath && path !== "/api/local/session")
        procedures.push(path);
    });
    await page.goto(daemon.url);
    await expect(page.getByText(prompt)).toBeVisible();
    expect(procedures).toEqual([]);
  });
}
