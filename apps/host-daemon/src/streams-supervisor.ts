import { randomBytes } from "node:crypto";
import { lstatSync, readlinkSync, renameSync, symlinkSync, unlinkSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createConnection } from "node:net";
import { basename, dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import type { EnvironmentHello, HostDaemonHolder } from "@sigo/environment/contract";
import { WebSocketServer } from "ws";

import { TERMINAL_WRITE_TIMEOUT_MS } from "./cli-terminal-write-contract.ts";
import { privatePeerHttp } from "./peer-http.ts";
import { hostProcessReader } from "./process-identity.ts";
import { readDaemonVersionAt } from "./protocol-client.ts";
import {
  ensurePrivateSocketDirectory,
  environmentSocketPath,
  isSocketGeneration,
} from "./protocol-socket-path.ts";
import type { NativeProcedures } from "./protocol-socket.ts";
import type { StreamChannelRegistration, StreamTransport } from "./stream-socket.ts";
import { createBridgeUpgradeHandler, type StreamAdmission } from "./streams-bridge-upgrade.ts";
import { createNativeBridgeHandler } from "./streams-native-bridge.ts";
import { refuseUpgrade } from "./websocket-server.ts";
import type { WorkbenchAccess } from "./workbench.ts";
import { prepareWorker, type WorkerProcess } from "./worker-process.ts";
import type { WorkerConfig } from "./worker-transport.ts";

interface Generation {
  readonly process: WorkerProcess;
  readonly appVersion: string;
  readonly nativePath: string;
  readonly started: string | undefined;
  readonly sockets: Set<() => void>;
  readonly nativeCalls: Set<Promise<void>>;
}

export interface PreparedStreams {
  promote(): void;
  dispose(): Promise<void>;
}

export interface StreamsSupervisor {
  readonly forward: StreamTransport;
  readonly appVersion: string | undefined;
  start(executable: string): Promise<void>;
  dropRemote(): void;
  prepare(executable: string): Promise<PreparedStreams>;
  stop(): Promise<void>;
}

export interface StreamsSupervisorOptions extends NativeProcedures {
  readonly config: WorkerConfig;
  readonly protocol: EnvironmentHello;
  readonly holder: HostDaemonHolder;
  readonly ownerDevice: NonNullable<NativeProcedures["ownerDevice"]>;
  readonly log: (message: string) => void;
}

// Keep existing native call budgets within the drain, with a bounded window for long read-only waits.
const nativeDrainMs = TERMINAL_WRITE_TIMEOUT_MS + 2_000;

function trackNativeCall(generation: Generation, response: ServerResponse): void {
  const promise = new Promise<void>((resolve) => {
    const finish = () => {
      response.off("close", finish);
      response.off("finish", finish);
      resolve();
    };
    response.once("close", finish);
    response.once("finish", finish);
  });
  generation.nativeCalls.add(promise);
  void promise.then(() => generation.nativeCalls.delete(promise));
}

function missing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export function createStreamsSupervisor({
  config,
  protocol,
  holder,
  diagnostics,
  ownerDevice,
  ownerAttach,
  terminalWrite,
  agentCommand,
  remoteComputer,
  ownerWorkbench,
  log,
}: StreamsSupervisorOptions): StreamsSupervisor {
  const lifetime = new AbortController();
  const stablePath = environmentSocketPath(config.stateDirectory);
  const nativeDirectory = dirname(stablePath);
  const nativePrefix = basename(stablePath, ".sock").slice(0, 32);
  const pending = new Map<string, StreamAdmission>();
  const remoteSockets = new Set<() => void>();
  const retirement = new Set<Promise<void>>();
  let active: Generation | undefined;
  let bridgeDirectory: string | undefined;
  let bridge: Awaited<ReturnType<typeof privatePeerHttp>> | undefined;
  const attaches = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 128 * 1024,
  });

  function activeWorker(request: IncomingMessage): Generation | undefined {
    const generation = active;
    const peer = bridge?.caller(request.socket);
    return generation &&
      !generation.process.signal.aborted &&
      peer?.pid === generation.process.pid &&
      peer.uid === process.geteuid?.() &&
      peer.started === generation.started
      ? generation
      : undefined;
  }
  let restarting: Promise<void> | undefined;
  let publishedPath: string | undefined;

  const bridgeUpgrade = createBridgeUpgradeHandler({
    ownerAttach,
    resolve: activeWorker,
    pending,
    attaches,
    addSocket: (generation, close) => generation.sockets.add(close),
    removeSocket: (generation, close) => generation.sockets.delete(close),
  });

  function forward(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    channel: StreamChannelRegistration,
    access: WorkbenchAccess,
    maxMessageBytes: number,
  ) {
    const generation = active;
    if (!generation || generation.process.signal.aborted)
      return refuseUpgrade(socket, 503, "stream_unavailable");
    const id = randomBytes(16).toString("hex");
    const admission: StreamAdmission = { channel, access, maxMessageBytes };
    pending.set(id, admission);
    const worker = createConnection(generation.process.path);
    const close = () => {
      pending.delete(id);
      generation.sockets.delete(close);
      remoteSockets.delete(close);
      // Fence input and detach the stable reader before the front socket can reconnect.
      admission.closeBridge?.();
      worker.destroy();
      socket.destroy();
    };
    generation.sockets.add(close);
    if (access.relay) remoteSockets.add(close);
    socket.once("close", close);
    worker.once("close", close);
    worker.on("error", close);
    worker.write(
      `GET /${id} HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
        `Sec-WebSocket-Key: ${String(request.headers["sec-websocket-key"])}\r\nSec-WebSocket-Version: 13\r\n` +
        `X-Stream-Protocol: ${channel.route.protocol}\r\nX-Stream-Max-Message: ${maxMessageBytes}\r\n\r\n`,
    );
    if (head.length) worker.write(head);
    socket.pipe(worker).pipe(socket);
  }

  function retire(generation: Generation, drain = false) {
    for (const close of generation.sockets) close();
    const stopped = (async () => {
      if (drain) {
        const wait = new AbortController();
        const signal = AbortSignal.any([lifetime.signal, wait.signal]);
        try {
          await Promise.race([
            Promise.all(generation.nativeCalls),
            delay(nativeDrainMs, undefined, { signal }).catch(() => undefined),
          ]);
        } finally {
          wait.abort();
        }
        // Allow the old worker to forward its last bridge response to the native client.
        await delay(1_000, undefined, { signal: lifetime.signal }).catch(() => undefined);
      }
      await generation.process.stop();
      try {
        unlinkSync(generation.nativePath);
      } catch (error) {
        if (!missing(error)) throw error;
      }
    })();
    retirement.add(stopped);
    void stopped.then(
      () => retirement.delete(stopped),
      (error: unknown) => {
        retirement.delete(stopped);
        log(String(error));
      },
    );
    return stopped;
  }

  function publishNative(generation: Generation) {
    try {
      const existing = lstatSync(stablePath);
      const owned = existing.uid === process.getuid?.();
      if (
        !owned ||
        (!existing.isSocket() &&
          !(existing.isSymbolicLink() && isSocketGeneration(stablePath, readlinkSync(stablePath))))
      )
        throw new Error("The Computer service endpoint must be an owned socket or generation.");
    } catch (error) {
      if (!missing(error)) throw error;
    }
    const temporary = `${generation.nativePath}.link`;
    symlinkSync(basename(generation.nativePath), temporary);
    try {
      renameSync(temporary, stablePath);
      publishedPath = generation.nativePath;
    } catch (error) {
      unlinkSync(temporary);
      throw error;
    }
  }

  async function prepare(executable: string): Promise<PreparedStreams> {
    if (!bridgeDirectory) throw new Error("The stream bridge is unavailable.");
    const nativePath = join(
      nativeDirectory,
      `${nativePrefix}-${randomBytes(8).toString("hex")}.sock`,
    );
    const process = await prepareWorker({
      executable,
      role: "streams",
      config: {
        ...config,
        streams: {
          bridgePath: join(bridgeDirectory, "bridge.sock"),
          nativeCaller: true,
          nativePath,
          holder,
          diagnostics: diagnostics !== undefined,
          ownerDevice: true,
          ownerAttach: ownerAttach !== undefined,
          terminalWrite: terminalWrite !== undefined,
          agentCommand: agentCommand !== undefined,
          remoteComputer: remoteComputer !== undefined,
          ownerWorkbench: ownerWorkbench !== undefined,
        },
      },
      signal: lifetime.signal,
      onMessage: () => undefined,
    });
    let candidate: Generation = {
      process,
      nativePath,
      started: (await hostProcessReader())?.(process.pid)?.started,
      sockets: new Set(),
      nativeCalls: new Set(),
      appVersion: protocol.appVersion,
    };
    try {
      const { holder: reported, appVersion } = await readDaemonVersionAt(
        nativePath,
        protocol,
        AbortSignal.any([process.signal, lifetime.signal, AbortSignal.timeout(2_000)]),
      );
      if (reported.pid !== holder.pid || reported.startedAt !== holder.startedAt)
        throw new Error("Candidate reported a different Computer service holder.");
      candidate = { ...candidate, appVersion };
      await process.activate();
      if (lifetime.signal.aborted) throw lifetime.signal.reason;
    } catch (error) {
      await retire(candidate);
      throw error;
    }
    return {
      promote() {
        process.signal.throwIfAborted();
        lifetime.signal.throwIfAborted();
        publishNative(candidate);
        const previous = active;
        active = candidate;
        log(`Streams worker active (pid ${process.pid}).`);
        if (previous) void retire(previous, true);
        void process.exited.then((reason) => {
          if (active !== candidate || lifetime.signal.aborted) return;
          active = undefined;
          log(`Streams worker exited (${reason}); restarting.`);
          restarting = (async () => {
            await retire(candidate);
            while (!lifetime.signal.aborted) {
              await delay(100, undefined, { signal: lifetime.signal });
              try {
                const replacement = await prepare(executable);
                try {
                  if (active) await replacement.dispose();
                  else replacement.promote();
                  return;
                } catch (error) {
                  await replacement.dispose();
                  throw error;
                }
              } catch {
                if (!lifetime.signal.aborted) log("Streams worker restart failed; retrying.");
                await delay(750, undefined, { signal: lifetime.signal });
              }
            }
          })().catch(() => undefined);
        });
      },
      dispose: () => retire(candidate),
    };
  }

  return {
    forward,
    prepare,
    get appVersion() {
      return active?.appVersion;
    },
    dropRemote() {
      for (const close of remoteSockets) close();
    },
    async start(executable) {
      await mkdir(nativeDirectory, { recursive: true, mode: 0o700 });
      ensurePrivateSocketDirectory(nativeDirectory);
      bridgeDirectory = await mkdtemp("/tmp/sigo-stream-");
      const bridgePath = join(bridgeDirectory, "bridge.sock");
      const handleNative = createNativeBridgeHandler({
        procedures: {
          diagnostics,
          ownerDevice,
          terminalWrite,
          agentCommand,
          remoteComputer,
          ownerWorkbench,
        },
        lifetime: lifetime.signal,
        resolve: activeWorker,
        track: (generation, response) => trackNativeCall(generation, response),
      });
      const http = createServer({ requestTimeout: 15_000, headersTimeout: 5_000 }, handleNative);
      http.on("upgrade", bridgeUpgrade);
      bridge = await privatePeerHttp(http, bridgePath);
      await bridge.start();
      await chmod(bridgePath, 0o600);
      const candidate = await prepare(executable);
      try {
        candidate.promote();
      } catch (error) {
        await candidate.dispose();
        throw error;
      }
    },
    async stop() {
      lifetime.abort();
      await restarting;
      if (active) await retire(active);
      await Promise.allSettled(retirement);
      if (publishedPath) {
        try {
          if (readlinkSync(stablePath) === basename(publishedPath)) unlinkSync(stablePath);
        } catch (error) {
          if (!missing(error)) log(String(error));
        }
      }
      await new Promise<void>((resolve) => attaches.close(() => resolve()));
      await bridge?.stop();
      if (bridgeDirectory) await rm(bridgeDirectory, { recursive: true, force: true });
    },
  };
}
