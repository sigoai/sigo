import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ServiceDiscovery } from "@sigo/access/server";
import { environmentHello } from "@sigo/environment/contract";
import { loadRelayIdentity } from "@sigo/environment/server";
import { accountEnvironmentChannelKeyPath } from "@sigo/relay/contract";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";

import { createDaemonRelayLink } from "../src/daemon-relay-link.ts";
import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";
import { readNativeDaemonStatus } from "../src/protocol-client.ts";
import { createRuntimeSupervisor } from "../src/runtime-supervisor.ts";
import type { WorkerProcess, WorkerStartOptions } from "../src/worker-process.ts";
import { listenPrivateWorkerSocket, WORKER_PROTOCOL } from "../src/worker-transport.ts";

let root: string;
const daemons: HostDaemon[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-resident-conv-"));
});

afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.stop();
  rmSync(root, { recursive: true, force: true });
});

function createMinimalRuntimeSpawner(baseDir: string) {
  const spawned: WorkerStartOptions[] = [];
  let nextPid = 80_000;

  const spawnWorker = async (start: WorkerStartOptions): Promise<WorkerProcess> => {
    spawned.push(start);
    const pid = nextPid++;
    const socketDir = mkdtempSync(join(baseDir, "sock-"));
    const socketPath = join(socketDir, "worker.sock");
    const lifetime = new AbortController();
    let resolveExit!: (reason: string) => void;
    const exited = new Promise<string>((resolve) => {
      resolveExit = resolve;
    });
    const server = await listenPrivateWorkerSocket(socketPath, (req, res) => {
      const body =
        req.url === "/publish-snapshots"
          ? { published: true, presenceSeq: 1, botsPublished: 0 }
          : req.url === "/idle-check"
            ? { idle: true, nextWakeAt: null }
            : {};
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    });
    return {
      pid,
      path: socketPath,
      executable: start.executable,
      exited,
      signal: lifetime.signal,
      health: { protocol: WORKER_PROTOCOL, role: "runtime", storage: "v1" },
      async activate() {
        start.onMessage({ type: "state", busy: false, nextWakeAt: null, exhausted: [] });
      },
      async quiesce() {},
      async stop() {
        if (!lifetime.signal.aborted) {
          lifetime.abort();
          server.close();
          server.closeAllConnections();
          resolveExit("SIGTERM");
        }
        await exited;
      },
    };
  };

  return { spawned, spawnWorker };
}

describe("SIGO-769 resident process convergence", () => {
  test("createRuntimeSupervisor runs standalone without companion Streams, Access, or Relay supervisors", async () => {
    const stateDirectory = join(root, "rt-state");
    const { spawned, spawnWorker } = createMinimalRuntimeSpawner(root);
    const logs: string[] = [];

    const supervisor = createRuntimeSupervisor(
      {
        executable: "/bin/sigo-v1",
        currentExecutable: async () => "/bin/sigo-v2",
        idleTimeoutMs: 60,
        spawnWorker,
      },
      { stateDirectory, environmentId: "env-standalone" },
      (message) => logs.push(message),
    );

    try {
      await supervisor.start();
      expect(spawned).toHaveLength(0);

      // Without companion workers, upgrade is a safe no-op rather than throwing.
      await supervisor.upgrade();
      expect(spawned).toHaveLength(0);

      // Demand wakes Runtime on demand and stops cleanly on idle.
      const snapshot = await supervisor.publishSnapshots();
      expect(snapshot.published).toBe(true);
      expect(spawned).toHaveLength(1);
      expect(spawned[0]?.role).toBe("runtime");

      await expect
        .poll(() => logs.some((line) => line.includes("Runtime worker idle; stopped")))
        .toBe(true);
    } finally {
      await supervisor.stop();
    }
  });

  test("startHostDaemon converges Access, Streams, Relay, and Workspace replica into one resident process", async () => {
    const stateDirectory = join(root, "daemon-state");
    const { spawned, spawnWorker } = createMinimalRuntimeSpawner(root);
    let replicaStartedFor: string | undefined;
    let replicaStopped = false;

    const started = await startHostDaemon({
      host: "cli",
      appVersion: "1.2.3",
      stateDirectory,
      coreSockets: [join(root, "missing-core.sock")],
      port: 0,
      workers: {
        executable: "/bin/sigo-converged",
        spawnWorker,
      },
      async startReplica(dir) {
        replicaStartedFor = dir;
        return {
          async stop() {
            replicaStopped = true;
          },
        };
      },
    });
    expect(started.kind).toBe("started");
    if (started.kind !== "started") return;
    daemons.push(started.hostDaemon);

    // Zero worker processes spawned at idle boot (no Access, Streams, Relay, Replica, or Runtime).
    expect(spawned).toHaveLength(0);
    expect(replicaStartedFor).toBe(stateDirectory);
    expect(replicaStopped).toBe(false);

    // Native CLI protocol socket is served directly in-process.
    const status = await readNativeDaemonStatus(
      stateDirectory,
      environmentHello("1.2.3"),
      AbortSignal.timeout(2_000),
      { diagnostics: true },
    );
    expect(status.appVersion).toBe("1.2.3");
    expect(status.holder.pid).toBe(process.pid);
    expect(status.diagnostics?.relay).toBe("unconfigured");

    await started.hostDaemon.stop();
    daemons.pop();
    expect(replicaStopped).toBe(true);
  });

  test("in-process Workspace replica startup failure degrades gracefully without stopping the Host daemon (ADR-0068)", async () => {
    const stateDirectory = join(root, "degraded-state");
    const { spawned, spawnWorker } = createMinimalRuntimeSpawner(root);
    const logs: string[] = [];

    const started = await startHostDaemon({
      host: "cli",
      appVersion: "1.2.3",
      stateDirectory,
      coreSockets: [join(root, "missing-core.sock")],
      port: 0,
      log: (message) => logs.push(message),
      workers: {
        executable: "/bin/sigo-converged",
        spawnWorker,
      },
      async startReplica() {
        throw new Error("keychain locked");
      },
    });
    expect(started.kind).toBe("started");
    if (started.kind !== "started") return;
    daemons.push(started.hostDaemon);

    expect(spawned).toHaveLength(0);
    expect(
      logs.some((line) => line.includes("Workspace replica") && line.includes("keychain locked")),
    ).toBe(true);

    // Core HTTP and native protocol socket still serve normally.
    const response = await fetch(`http://127.0.0.1:${started.hostDaemon.port}/`);
    expect(response.status).toBe(200);
    const status = await readNativeDaemonStatus(
      stateDirectory,
      environmentHello("1.2.3"),
      AbortSignal.timeout(2_000),
      { diagnostics: true },
    );
    expect(status.holder.pid).toBe(process.pid);
  });

  test("in-process DaemonRelayLink publishes Environment channel keys for Secure channel clients", async () => {
    const stateDirectory = join(root, "relay-keys-state");
    mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
    const environmentId = crypto.randomUUID();
    const identity = await loadRelayIdentity(stateDirectory);
    const expectedPath = accountEnvironmentChannelKeyPath(environmentId);
    let publishedBody: string | undefined;

    const service = createServer((req, res) => {
      if (req.method === "PUT" && req.url === expectedPath) {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          publishedBody = Buffer.concat(chunks).toString("utf8");
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end("{}");
        });
        return;
      }
      if (req.url === "/.well-known/sigo-service") {
        res.writeHead(503);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    service.listen(0, "127.0.0.1");
    await once(service, "listening");
    const address = service.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port.");
    const serviceUrl = new URL(`http://127.0.0.1:${address.port}`);
    const shutdown = new AbortController();

    try {
      const link = createDaemonRelayLink({
        stateDirectory,
        environmentId,
        identity,
        shutdown: shutdown.signal,
        serviceDiscovery: new ServiceDiscovery(),
        serviceOrigin: () => serviceUrl,
        acceptChannel: async () => {},
        relaySupervisor: () => undefined,
        coreDiagnostics: async () => ({ state: "not_found", source: "explicit" }),
        onReady: () => {},
        preview: async () => ({ requestId: "", status: 404, headers: {}, bodyBase64: "" }),
        runtimeFrame: () => false,
        hasRuntimeSupervisor: () => false,
        botFrame: () => false,
      });
      link.refresh();

      await expect.poll(() => publishedBody, { timeout: 5_000 }).toBeDefined();
      const parsed = z
        .object({ environmentId: z.string(), signature: z.string() })
        .parse(JSON.parse(publishedBody!));
      expect(parsed.environmentId).toBe(environmentId);
      expect(parsed.signature.length).toBeGreaterThan(0);
    } finally {
      shutdown.abort();
      service.close();
      service.closeAllConnections();
    }
  });
});
