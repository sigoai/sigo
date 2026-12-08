import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { basename, dirname, join } from "node:path";

import { expect } from "@playwright/test";

import { cleanUp, coreRpc, startCore } from "./core-fixture.ts";

export const machineProbeName = "machine-image-probe";
export const hostProbeName = "host-image-probe";

function coreEnv(root: string, socket: string, path: string) {
  return {
    PATH: path,
    HOME: root,
    HC_SOCKET: socket,
    HC_SESSION: basename(root),
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
}

export interface ClipboardMachinePair {
  root: string;
  source: Awaited<ReturnType<typeof startCore>>;
  destination: Awaited<ReturnType<typeof startCore>>;
  targetFiles: string;
  hostFiles: string;
}

/** Machine target uses the real core-to-core protocol, wired to a second isolated environment via test-only commands. */
export async function withClipboardMachine(
  hc: string,
  verify: (pair: ClipboardMachinePair) => Promise<void>,
  targetParentDirectory?: string,
) {
  const root = mkdtempSync("/tmp/s269-");
  const hostRoot = join(root, "host");
  const targetParent = targetParentDirectory ? join(root, targetParentDirectory) : root;
  const targetRoot = join(targetParent, "core 终端's");
  let source: Awaited<ReturnType<typeof startCore>> | undefined;
  let destination: Awaited<ReturnType<typeof startCore>> | undefined;
  try {
    if (targetParentDirectory) mkdirSync(targetParent);
    source = await startCore(hostRoot, hostProbeName, undefined, { mode: "bracketed-paste" });
    destination = await startCore(targetRoot, machineProbeName, undefined, {
      mode: "bracketed-paste",
    });
    const path = `${dirname(hc)}:${process.env.PATH ?? ""}`;
    const env = coreEnv(targetRoot, destination.socketPath, path);
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const via = join(root, "via");
    writeFileSync(
      via,
      `#!/bin/sh\nexec /usr/bin/env -i ${Object.entries(env)
        .map(([key, value]) => quote(`${key}=${value}`))
        .join(" ")} /bin/sh -c "$1"\n`,
      { mode: 0o700 },
    );
    execFileSync(hc, ["machine", "add", "--temp", "--via", via, "--name", "target"], {
      env: coreEnv(hostRoot, source.socketPath, path),
      cwd: hostRoot,
      timeout: 20_000,
    });
    const socket = source.socketPath;
    await expect(async () => {
      const reply = await coreRpc(socket, "terminal.get", { terminal: "target/t7" });
      expect(reply.result).toMatchObject({ address: "target/t7", state: "live" });
    }).toPass();
    await verify({
      root,
      source,
      destination,
      targetFiles: join(targetRoot, "herdr-core", basename(targetRoot), "files", "t7"),
      hostFiles: join(hostRoot, "herdr-core", basename(hostRoot), "files", "t7"),
    });
  } finally {
    await cleanUp(
      () => source?.stop(),
      () => destination?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
}

/** Hold one independent terminal file RPC while continuing to forward screen updates, input, and other core requests. */
export async function holdCorePut(
  socket: string,
  actual: string,
  method: "terminal.put" | "terminal.put_finish" = "terminal.put",
) {
  let release: (() => void) | undefined;
  let heldConnectionClosed = false;
  const clients = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = createConnection(actual);
    clients.add(client);
    let pending: Buffer[] | undefined;
    client.on("data", (data: Buffer) => {
      if (pending) {
        pending.push(data);
      } else if (data.includes(`"method":"${method}"`)) {
        pending = [data];
        client.once("close", () => {
          heldConnectionClosed = true;
        });
        release = () => {
          if (!client.destroyed && pending) for (const part of pending) upstream.write(part);
          pending = undefined;
        };
      } else upstream.write(data);
    });
    upstream.pipe(client);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.once("close", () => {
      clients.delete(client);
      upstream.destroy();
    });
  });
  server.listen(socket);
  await once(server, "listening");
  return {
    socket,
    release: () => release,
    heldConnectionClosed: () => heldConnectionClosed,
    async stop() {
      const closed = once(server, "close");
      server.close();
      for (const client of clients) client.destroy();
      await closed;
    },
  };
}

/** Hold a single real core file chunk request while forwarding other connections and subsequent aborts normally. */
export async function pauseCoreChunk(socket: string, actual: string, held: () => void) {
  const clients = new Set<Socket>();
  let paused: Socket | undefined;
  const server = createServer((client) => {
    const upstream = createConnection(actual);
    clients.add(client);
    client.on("data", (data: Buffer) => {
      // Once held, also buffer subsequent bytes on this connection (a chunk may span multiple data events) so core simply waits for this chunk without seeing a half-written request.
      if (paused === client) return;
      if (!paused && data.includes('"method":"terminal.put_chunk"')) {
        paused = client;
        held();
      } else upstream.write(data);
    });
    upstream.pipe(client);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.once("close", () => {
      clients.delete(client);
      upstream.destroy();
    });
  });
  server.listen(socket);
  await once(server, "listening");
  return {
    socket,
    async stop() {
      const closed = once(server, "close");
      server.close();
      for (const client of clients) client.destroy();
      await closed;
    },
  };
}
