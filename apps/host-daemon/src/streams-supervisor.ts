import { randomBytes } from "node:crypto";
import { lstatSync, readlinkSync, renameSync, symlinkSync, unlinkSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createConnection } from "node:net";
import { basename, dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import { ownerDeviceCommandSchema } from "@sigo/access/contract";
import type { EnvironmentHello, HostDaemonHolder } from "@sigo/environment/contract";
import { WebSocketServer } from "ws";

import { agentCallSchema, agentCallTimeout, isAgentWrite } from "./cli-agent-contract.ts";
import { writeAgentRecords } from "./cli-agent-stream.ts";
import {
  terminalWriteCallSchema,
  TERMINAL_WRITE_TIMEOUT_MS,
} from "./cli-terminal-write-contract.ts";
import { cliWorkbenchOperationSchema } from "./cli-workbench-contract.ts";
import { readJson, reject, send } from "./http-io.ts";
import {
  CLI_TERMINAL_ATTACH_PATH,
  nativeCallEnvelope,
  nativeCallerSchema,
  readNativeCall,
  type NativeCaller,
} from "./native-caller.ts";
import { privatePeerHttp } from "./peer-http.ts";
import { hostProcessReader } from "./process-identity.ts";
import { readDaemonVersionAt } from "./protocol-client.ts";
import {
  ensurePrivateSocketDirectory,
  environmentSocketPath,
  isSocketGeneration,
} from "./protocol-socket-path.ts";
import type { NativeProcedures } from "./protocol-socket.ts";
import { isRemoteComputerWrite, remoteComputerCommandSchema } from "./remote-computer-contract.ts";
import type { StreamChannelRegistration, StreamTransport } from "./stream-socket.ts";
import { acceptWebSocket, refuseUpgrade, upgradeRefusal } from "./websocket-server.ts";
import { MAX_WORKBENCH_BODY_BYTES, type WorkbenchAccess } from "./workbench.ts";
import { prepareWorker, type WorkerProcess } from "./worker-process.ts";
import type { WorkerConfig } from "./worker-transport.ts";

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

  function bridgeUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    if (request.url === CLI_TERMINAL_ATTACH_PATH && ownerAttach) {
      const generation = activeWorker(request);
      if (!generation) return refuseUpgrade(socket, 403, "stream_unavailable");
      let caller: NativeCaller;
      try {
        const encoded = request.headers["x-native-caller"];
        if (typeof encoded !== "string" || encoded.length > 256) throw new Error();
        caller = nativeCallerSchema.parse(
          JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")),
        );
      } catch {
        return refuseUpgrade(socket, 400, "invalid_upgrade");
      }
      attaches.handleUpgrade(request, socket, head, (peer) => {
        const close = () => peer.terminate();
        generation.sockets.add(close);
        peer.once("close", () => generation.sockets.delete(close));
        ownerAttach(peer, caller);
      });
      return;
    }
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
      const http = createServer({ requestTimeout: 15_000, headersTimeout: 5_000 }, (req, res) => {
        const generation = activeWorker(req);
        if (!generation) return reject(res, 403, "worker_unavailable");
        if (req.method !== "POST") return reject(res, 404, "not_found");
        trackNativeCall(generation, res);
        if (req.url === "/cli-agent" && agentCommand) {
          const closed = new AbortController();
          res.once("close", () => closed.abort());
          void readJson(req, MAX_WORKBENCH_BODY_BYTES)
            .then(async (body) => {
              if (res.destroyed) return;
              const call = readNativeCall(
                agentCallSchema,
                body,
                (legacy) => !isAgentWrite(legacy.operation),
              );
              if (!call) return reject(res, 400, "invalid_request");
              const signal = AbortSignal.any([
                closed.signal,
                lifetime.signal,
                AbortSignal.timeout(agentCallTimeout(call.command)),
              ]);
              await writeAgentRecords(res, agentCommand(call.command, signal, call.caller));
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
              const command = readNativeCall(
                remoteComputerCommandSchema,
                body,
                (input) => !isRemoteComputerWrite(input),
              );
              if (!command) return reject(res, 400, "invalid_request");
              send(res, 200, await remoteComputer(command.command, command.caller));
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
              const operation = readNativeCall(cliWorkbenchOperationSchema, body, () => true);
              if (!operation) return reject(res, 400, "invalid_request");
              const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
              send(res, 200, await ownerWorkbench(operation.command, signal, operation.caller));
            })
            .catch(() => reject(res, 503, "core_unavailable"));
          return;
        }
        if (req.url === "/terminal-write" && terminalWrite) {
          const closed = new AbortController();
          res.once("close", () => closed.abort());
          void readJson(req, MAX_WORKBENCH_BODY_BYTES)
            .then(async (body) => {
              if (res.destroyed) return;
              const call = nativeCallEnvelope(terminalWriteCallSchema).safeParse(body);
              if (!call.success) return reject(res, 400, "invalid_request");
              const signal = AbortSignal.any([
                closed.signal,
                lifetime.signal,
                AbortSignal.timeout(TERMINAL_WRITE_TIMEOUT_MS),
              ]);
              send(res, 200, await terminalWrite(call.data.command, call.data.caller, signal));
            })
            .catch(() => reject(res, 503, "terminal_unavailable"));
          return;
        }
        if (req.url === "/owner-device") {
          void readJson(req, MAX_WORKBENCH_BODY_BYTES)
            .then(async (body) => {
              if ((req.destroyed && !req.complete) || res.destroyed) return;
              const command = readNativeCall(
                ownerDeviceCommandSchema,
                body,
                ({ action }) => action === "list",
              );
              if (!command) return reject(res, 400, "invalid_request");
              send(res, 200, await ownerDevice(command.command, command.caller));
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
