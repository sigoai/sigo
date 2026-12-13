import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { linkEnvironmentToAccount, loadEnvironmentId } from "@sigo/environment/server";
import { ACCOUNT_ENVIRONMENTS_PATH } from "@sigo/relay/contract";
import { afterEach, expect, test } from "vitest";

// `sigo start` must exit promptly on SIGTERM: even if the Relay connection close handshake gets no response,
// the process must not hang waiting for it. The Relay stub accepts the WebSocket upgrade without sending a
// challenge or close frame, simulating an unresponsive Relay under load.
// The Host daemon is linked to a Service stub whose discovery document advertises a separate Relay origin (ADR-0040),
// so this also proves `sigo start` reads the Relay origin from discovery instead of connecting to the Service.

const main = fileURLToPath(new URL("../../cli/src/main.ts", import.meta.url));
let root: string | undefined;
const servers: Server[] = [];
const openSockets = new Set<Socket>();
let child: ChildProcess | undefined;

async function listen(server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener.");
  return `http://127.0.0.1:${address.port}`;
}

/** Relay stub that accepts the upgrade and stays silent afterward; `connected` resolves with the first upgrade path. */
async function silentRelay(version: "v1" | "v2") {
  let upgraded: (path: string) => void = () => {};
  const connected = new Promise<string>((resolve) => {
    upgraded = resolve;
  });
  const server = createServer((_request, response) => response.writeHead(404).end());
  server.on("upgrade", (request, socket: Socket) => {
    if (!request.url?.startsWith(`/${version}/`)) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    openSockets.add(socket);
    socket.once("close", () => openSockets.delete(socket));
    socket.on("error", () => socket.destroy());
    const accept = createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        `Sec-WebSocket-Protocol: ${request.headers["sec-websocket-protocol"]?.split(",")[0]?.trim()}`,
        "",
        "",
      ].join("\r\n"),
    );
    upgraded(request.url ?? "");
  });
  return { origin: await listen(server), connected };
}

/** Service (API) stub: discovery pointing at `relay`, plus the two Account routes `linkEnvironmentToAccount` calls. Counts WebSocket upgrades it receives. */
async function serviceStub(relay: string) {
  const upgrades: string[] = [];
  const server = createServer((request, response) => {
    const json = (body: unknown) =>
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/.well-known/sigo")
      return json({
        service: "sigo",
        version: 2,
        providers: ["github"],
        jwks: new URL("/api/auth/jwks", origin).href,
        web: "https://web.example",
        relay,
      });
    if (url.pathname === "/api/auth/get-session")
      return json({
        user: { id: "account-1", name: "Ada", email: "ada@example.com" },
        session: { expiresAt: new Date(Date.now() + 60_000).toISOString() },
      });
    if (url.pathname === ACCOUNT_ENVIRONMENTS_PATH && request.method === "POST") {
      request.resume();
      return json({ environmentId: "linked" });
    }
    response.writeHead(404).end();
  });
  server.on("upgrade", (request, socket: Socket) => {
    upgrades.push(request.url ?? "");
    socket.destroy();
  });
  const origin = await listen(server);
  return { origin, upgrades };
}

afterEach(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
  }
  child = undefined;
  for (const socket of openSockets) socket.destroy();
  for (const server of servers.splice(0)) {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

test.each(["v1", "v2"] as const)(
  "sigo start discovers a %s Relay and exits on SIGTERM when Relay ignores the close handshake",
  async (version) => {
    root = mkdtempSync(join(tmpdir(), "sigo-cli-stop-"));
    const stateDirectory = join(root, "state");
    const relay = await silentRelay(version);
    const service = await serviceStub(relay.origin);
    const linked = await linkEnvironmentToAccount({
      service: new URL(service.origin),
      bearer: "session-token",
      stateDirectory,
      name: "Test computer",
    });
    expect(linked.kind).toBe("linked");
    const environmentId = loadEnvironmentId(stateDirectory);

    const started = spawn(process.execPath, ["--conditions=@sigo/source", main, "start"], {
      env: {
        ...process.env,
        SIGO_STATE_DIR: stateDirectory,
        HC_SOCKET: join(root, "missing-core.sock"),
        XDG_RUNTIME_DIR: root,
        XDG_STATE_HOME: root,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = started;
    let output = "";
    started.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
    });
    started.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
    });
    // The Relay connection goes to the discovered Relay origin, never to the Service origin.
    expect(new URL(await relay.connected, relay.origin).pathname).toBe(
      `/${version}/environments/${environmentId}/${version === "v1" ? "companion" : "host"}`,
    );
    expect(service.upgrades).toEqual([]);
    await expect.poll(() => output, { timeout: 10_000 }).toMatch(/Listening at /);

    const exited = once(started, "exit");
    started.kill("SIGTERM");
    // If it hangs waiting on the close handshake, the process never exits and the test timeout catches it; avoids wall-clock bounds under load.
    await exited;
    expect(started.exitCode).toBe(0);
  },
);
