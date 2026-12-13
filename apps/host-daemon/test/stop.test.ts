import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";

// Do not wait for core replies during stop: even if an in-flight request is stuck on core (doc.get never replies), stop() must return promptly.
// Starts via the public startHostDaemon entrypoint and triggers a layout read as the local owner (redeeming a one-time token for a cookie).

let root: string;
let core: Server | undefined;
const coreSockets = new Set<Socket>();
let hostDaemon: HostDaemon | undefined;

/** Replies to hello and terminal.list, records doc.get without ever replying. */
async function silentDocumentCore(socketPath: string) {
  let documentRequested: () => void = () => {};
  const requested = new Promise<void>((resolve) => {
    documentRequested = resolve;
  });
  const server = createServer((socket) => {
    coreSockets.add(socket);
    socket.once("close", () => coreSockets.delete(socket));
    socket.on("error", () => socket.destroy());
    let pending = "";
    socket.setEncoding("utf8").on("data", (chunk: string) => {
      pending += chunk;
      let newline = pending.indexOf("\n");
      while (newline >= 0) {
        const { id, method } = JSON.parse(pending.slice(0, newline)) as {
          id: number;
          method: string;
        };
        pending = pending.slice(newline + 1);
        newline = pending.indexOf("\n");
        if (method === "doc.get") {
          documentRequested();
          continue;
        }
        const result =
          method === "hello"
            ? { core: { id: "silent-core" }, generation: 1, framed: false }
            : { terminals: [] };
        socket.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
      }
    });
  });
  server.listen(socketPath);
  await once(server, "listening");
  core = server;
  return { requested };
}

/** Local owner client: sends Origin and uses the local owner cookie redeemed from the one-time token. */
function localClient(port: number) {
  const origin = `http://127.0.0.1:${port}`;
  let cookie: string | undefined;
  return async function post(path: string, body: object) {
    const response = await fetch(new URL(path, origin), {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...(cookie && { Cookie: cookie }),
      },
      body: JSON.stringify(body),
    });
    const set = response.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return { status: response.status, body: await response.json() };
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-stop-"));
  vi.stubEnv("XDG_RUNTIME_DIR", root);
  vi.stubEnv("XDG_STATE_HOME", root);
  vi.stubEnv("HC_SESSION", undefined);
});

afterEach(async () => {
  await hostDaemon?.stop();
  hostDaemon = undefined;
  if (core) {
    const closed = once(core, "close");
    for (const socket of coreSockets) socket.destroy();
    core.close();
    await closed;
    core = undefined;
  }
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

test("core 不回复时 stop() 中止进行中的请求并及时返回", async () => {
  const socket = join(root, "core.sock");
  const { requested: documentRequested } = await silentDocumentCore(socket);
  vi.stubEnv("HC_SOCKET", socket);
  const result = await startHostDaemon({
    host: "cli",
    stateDirectory: join(root, "state"),
    port: 0,
  });
  if (result.kind !== "started") throw new Error("Host daemon already running.");
  hostDaemon = result.hostDaemon;

  const post = localClient(hostDaemon.port);
  const token = hostDaemon.localWorkbenchUrl().searchParams.get("token");
  expect((await post("/api/local/session", { token })).status).toBe(200);
  // core RPC has a 3-second timeout; stopping must actively abort the request instead of waiting for it to time out.
  // Freezing timers before sending the request ensures the timeout never fires, so an implementation that waits for
  // timeout will hang (caught by the test timeout) without measuring wall clock under load.
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
  try {
    const layout = post("/api/layout", { coreId: "silent-core" }).catch(() => undefined);
    await documentRequested;
    await hostDaemon.stop();
    hostDaemon = undefined;
    await layout;
  } finally {
    vi.useRealTimers();
  }
});
