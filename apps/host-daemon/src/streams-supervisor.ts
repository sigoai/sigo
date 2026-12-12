import { randomBytes } from "node:crypto";
import { lstatSync, readlinkSync, renameSync, symlinkSync, unlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { createConnection } from "node:net";
import { basename, dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import {
  ownerDeviceCommandSchema,
  type OwnerDeviceCommand,
  type OwnerDeviceResult,
} from "@sigo/access/contract";
import type {
  EnvironmentHello,
  HostDaemonDiagnostics,
  HostDaemonHolder,
} from "@sigo/environment/contract";

import { agentCallSchema, agentCallTimeout } from "./cli-agent-contract.ts";
import type { AgentProcedure } from "./cli-agent-remote.ts";
import { writeAgentRecords } from "./cli-agent-stream.ts";
import {
  cliWorkbenchOperationSchema,
  type CliWorkbenchOperation,
  type CliWorkbenchReply,
} from "./cli-workbench-contract.ts";
import { readJson, reject, send } from "./http-io.ts";
import { readDaemonVersionAt } from "./protocol-client.ts";
import {
  ensurePrivateSocketDirectory,
  environmentSocketPath,
  isSocketGeneration,
} from "./protocol-socket-path.ts";
import {
  remoteComputerCommandSchema,
  type RemoteComputerCommand,
  type RemoteComputerResult,
} from "./remote-computer-contract.ts";
import type { StreamChannelRegistration, StreamTransport } from "./stream-socket.ts";
import { acceptWebSocket, refuseUpgrade, upgradeRefusal } from "./websocket-server.ts";
import { MAX_WORKBENCH_BODY_BYTES, type WorkbenchAccess } from "./workbench.ts";
import { prepareWorker, type WorkerProcess } from "./worker-process.ts";
import { listenPrivateWorkerSocket, type WorkerConfig } from "./worker-transport.ts";

interface StreamAdmission {
  readonly channel: StreamChannelRegistration;
  readonly access: WorkbenchAccess;
  readonly maxMessageBytes: number;
  closeBridge?: () => void;
}

interface Generation {
  readonly process: WorkerProcess;
  readonly appVersion: string;
  readonly nativePath: string;
  readonly sockets: Set<() => void>;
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

export interface StreamsSupervisorOptions {
  readonly config: WorkerConfig;
  readonly protocol: EnvironmentHello;
  readonly holder: HostDaemonHolder;
  readonly diagnostics?: () => Promise<HostDaemonDiagnostics>;
  readonly ownerWorkbench?: (
    operation: CliWorkbenchOperation,
    signal: AbortSignal,
  ) => Promise<CliWorkbenchReply>;
  readonly agentCommand?: AgentProcedure;
  readonly remoteComputer?: (command: RemoteComputerCommand) => Promise<RemoteComputerResult>;
  readonly ownerDevice: (
    command: OwnerDeviceCommand,
  ) => OwnerDeviceResult | Promise<OwnerDeviceResult>;
  readonly log: (message: string) => void;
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
  let bridge: Awaited<ReturnType<typeof listenPrivateWorkerSocket>> | undefined;
  let restarting: Promise<void> | undefined;
  let publishedPath: string | undefined;

  function bridgeUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    const id = request.url?.slice(1) ?? "";
    const admission = pending.get(id);
    if (!admission || upgradeRefusal(request))
      return refuseUpgrade(socket, 403, "stream_unavailable");
    pending.delete(id);
    const { channel, access, maxMessageBytes } = admission;
    if (!access.active()) return refuseUpgrade(socket, 401, "session_required");
    acceptWebSocket(
      request,
      socket,
      head,
      channel.route.protocol,
      maxMessageBytes,
      (connection) => {
        const handlers = channel.open(access, connection);
        let open = true;
        const close = () => {
          if (!open) return;
          open = false;
          handlers.close();
        };
        admission.closeBridge = () => {
          close();
          socket.destroy();
        };
        return { ...handlers, close };
      },
    );
  }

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

  function retire(generation: Generation, graceMs = 0) {
    for (const close of generation.sockets) close();
    const stopped = (async () => {
      if (graceMs)
        await delay(graceMs, undefined, { signal: lifetime.signal }).catch(() => undefined);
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
          nativePath,
          holder,
          diagnostics: diagnostics !== undefined,
          ownerDevice: true,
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
      sockets: new Set(),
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
        if (previous) void retire(previous, 1_000);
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
      bridge = await listenPrivateWorkerSocket(join(bridgeDirectory, "bridge.sock"), (req, res) => {
        if (req.method !== "POST") return reject(res, 404, "not_found");
        if (req.url === "/cli-agent" && agentCommand) {
          const closed = new AbortController();
          res.once("close", () => closed.abort());
          void readJson(req, MAX_WORKBENCH_BODY_BYTES)
            .then(async (body) => {
              if (res.destroyed) return;
              const call = agentCallSchema.safeParse(body);
              if (!call.success) return reject(res, 400, "invalid_request");
              const signal = AbortSignal.any([
                closed.signal,
                lifetime.signal,
                AbortSignal.timeout(agentCallTimeout(call.data)),
              ]);
              await writeAgentRecords(res, agentCommand(call.data, signal));
            })
            .catch(() => {
              if (res.headersSent) res.destroy();
              else reject(res, 503, "agent_unavailable");
            });
          return;
        }
        if (req.url === "/remote-computer" && remoteComputer) {
          void readJson(req, MAX_WORKBENCH_BODY_BYTES)
            .then(async (body) => {
              if ((req.destroyed && !req.complete) || res.destroyed) return;
              const command = remoteComputerCommandSchema.safeParse(body);
              if (!command.success) return reject(res, 400, "invalid_request");
              send(res, 200, await remoteComputer(command.data));
            })
            .catch(() => reject(res, 503, "remote_computer_unavailable"));
          return;
        }
        if (req.url === "/owner-workbench" && ownerWorkbench) {
          const controller = new AbortController();
          res.once("close", () => controller.abort());
          void readJson(req, MAX_WORKBENCH_BODY_BYTES)
            .then(async (body) => {
              if ((req.destroyed && !req.complete) || res.destroyed) return;
              const operation = cliWorkbenchOperationSchema.safeParse(body);
              if (!operation.success) return reject(res, 400, "invalid_request");
              const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
              send(res, 200, await ownerWorkbench(operation.data, signal));
            })
            .catch(() => reject(res, 503, "core_unavailable"));
          return;
        }
        if (req.url === "/owner-device") {
          void readJson(req, MAX_WORKBENCH_BODY_BYTES)
            .then(async (body) => {
              if ((req.destroyed && !req.complete) || res.destroyed) return;
              const command = ownerDeviceCommandSchema.safeParse(body);
              if (!command.success) return reject(res, 400, "invalid_request");
              send(res, 200, await ownerDevice(command.data));
            })
            .catch(() => reject(res, 503, "access_unavailable"));
          return;
        }
        if (req.url !== "/diagnostics" || !diagnostics) return reject(res, 404, "not_found");
        void diagnostics().then(
          (report) => send(res, 200, report),
          () => reject(res, 503, "diagnostics_unavailable"),
        );
      });
      bridge.on("upgrade", bridgeUpgrade);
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
      if (bridge) {
        const server = bridge;
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
      }
      if (bridgeDirectory) await rm(bridgeDirectory, { recursive: true, force: true });
    },
  };
}
