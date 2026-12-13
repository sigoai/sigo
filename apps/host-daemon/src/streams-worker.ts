import type { IncomingMessage } from "node:http";
import { dirname } from "node:path";
import type { Duplex } from "node:stream";

import { ownerDeviceResultSchema } from "@sigo/access/contract";
import { environmentHello, hostDaemonDiagnosticsSchema } from "@sigo/environment/contract";
import { WebSocket } from "ws";
import { z } from "zod";

import { isAgentWrite } from "./cli-agent-contract.ts";
import { readAgentRecords } from "./cli-agent-stream.ts";
import { terminalWriteResultSchema } from "./cli-terminal-write-contract.ts";
import { cliWorkbenchReplySchema } from "./cli-workbench-contract.ts";
import { reject, send } from "./http-io.ts";
import { CLI_TERMINAL_ATTACH_PATH, type NativeCaller } from "./native-caller.ts";
import {
  ensurePrivateSocketDirectory,
  verifyPrivateEnvironmentSocket,
} from "./protocol-socket-path.ts";
import { startProtocolSocketAt } from "./protocol-socket.ts";
import { isRemoteComputerWrite, remoteComputerResultSchema } from "./remote-computer-contract.ts";
import { acceptWebSocket, refuseUpgrade, upgradeRefusal } from "./websocket-server.ts";
import {
  listenPrivateWorkerSocket,
  requestWorkerJson,
  sendParent,
  waitForParentDisconnect,
  workerRequest,
  WORKER_PROTOCOL,
  type WorkerConfig,
} from "./worker-transport.ts";

const headers = z.object({
  "x-stream-protocol": z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/),
  "x-stream-max-message": z.coerce
    .number()
    .int()
    .positive()
    .max(16 * 1024 * 1024),
});

export async function runStreamsWorker(
  path: string,
  config: NonNullable<WorkerConfig["streams"]>,
  version: string,
): Promise<void> {
  ensurePrivateSocketDirectory(dirname(config.bridgePath));
  verifyPrivateEnvironmentSocket(config.bridgePath);
  const fronts = new Set<Duplex>();
  let active = false;
  const legacyBridge = !config.nativeCaller;
  const payload = (command: unknown, caller: NativeCaller) =>
    legacyBridge ? command : { command, caller };
  const stopNative = await startProtocolSocketAt(
    config.nativePath,
    environmentHello(version),
    config.holder,
    {
      legacyBridge,
      diagnostics: config.diagnostics
        ? async () =>
            hostDaemonDiagnosticsSchema.parse(
              await requestWorkerJson(
                config.bridgePath,
                "/diagnostics",
                undefined,
                AbortSignal.timeout(1250),
              ),
            )
        : undefined,
      terminalWrite: config.terminalWrite
        ? async (command, caller, signal) =>
            terminalWriteResultSchema.parse(
              await requestWorkerJson(
                config.bridgePath,
                "/terminal-write",
                payload(command, caller),
                signal,
              ),
            )
        : undefined,
      ownerAttach: config.ownerAttach
        ? (front, caller) => relayNativeAttach(front, config.bridgePath, caller)
        : undefined,
      remoteComputer: config.remoteComputer
        ? async (command, caller) => {
            if (legacyBridge && isRemoteComputerWrite(command))
              return { kind: "error", code: "caller_identity_unavailable" };
            return remoteComputerResultSchema.parse(
              await requestWorkerJson(
                config.bridgePath,
                "/remote-computer",
                payload(command, caller),
                AbortSignal.timeout(15_000),
              ),
            );
          }
        : undefined,
      ownerWorkbench: config.ownerWorkbench
        ? async (command, signal, caller) =>
            cliWorkbenchReplySchema.parse(
              await requestWorkerJson(
                config.bridgePath,
                "/owner-workbench",
                payload(command, caller),
                signal,
              ),
            )
        : undefined,
      agentCommand: config.agentCommand
        ? async function* (command, signal, caller) {
            if (legacyBridge && isAgentWrite(command.operation)) {
              yield { kind: "error", code: "caller_identity_unavailable" };
              return;
            }
            const reply = await workerRequest(config.bridgePath, "/cli-agent", {
              body: payload(command, caller),
              signal,
            }).response;
            if (reply.statusCode !== 200) {
              reply.destroy();
              throw new Error("Agent command bridge unavailable.");
            }
            yield* readAgentRecords(reply);
          }
        : undefined,
      ownerDevice: config.ownerDevice
        ? async (command, caller) => {
            if (legacyBridge && command.action !== "list")
              return { kind: "error", code: "caller_identity_unavailable" };
            return ownerDeviceResultSchema.parse(
              await requestWorkerJson(
                config.bridgePath,
                "/owner-device",
                payload(command, caller),
                AbortSignal.timeout(5_000),
              ),
            );
          }
        : undefined,
    },
  );
  try {
    const server = await listenPrivateWorkerSocket(path, (request, response) => {
      switch (request.url) {
        case "/health":
          return send(response, 200, { protocol: WORKER_PROTOCOL, role: "streams", storage: "" });
        case "/activate":
          active = true;
          return send(response, 200, {});
        case "/quiesce":
          active = false;
          for (const front of fronts) front.destroy();
          return send(response, 200, {});
        default:
          return reject(response, 404, "not_found");
      }
    });
    server.on("upgrade", (request, socket, head) => {
      if (!active) return refuseUpgrade(socket, 503, "stream_unavailable");
      const parsed = headers.safeParse(request.headers);
      const token = request.url?.slice(1);
      if (!parsed.success || !token || !/^[a-f0-9]{32}$/.test(token) || upgradeRefusal(request))
        return refuseUpgrade(socket, 400, "invalid_upgrade");
      const protocol = parsed.data["x-stream-protocol"];
      const limit = parsed.data["x-stream-max-message"];
      fronts.add(socket);
      socket.once("close", () => fronts.delete(socket));
      tunnel(request, socket, head, config.bridgePath, token, protocol, limit);
    });
    sendParent("listening");
    await waitForParentDisconnect(async () => {
      for (const front of fronts) front.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    });
  } finally {
    await stopNative();
  }
}

function tunnel(
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  bridgePath: string,
  token: string,
  protocol: string,
  limit: number,
) {
  socket.pause();
  const peer = new WebSocket(`ws+unix://${bridgePath}:/${token}`, protocol, {
    perMessageDeflate: false,
    maxPayload: limit,
    handshakeTimeout: 1_000,
  });
  peer.binaryType = "arraybuffer";
  socket.once("close", () => peer.terminate());
  socket.on("error", () => socket.destroy());
  peer.on("error", () => socket.destroy());
  peer.once("close", () => socket.destroy());
  peer.once("open", () => {
    if (socket.destroyed) {
      peer.terminate();
      return;
    }
    const connection = acceptWebSocket(request, socket, head, protocol, limit, () => ({
      message(data) {
        if (peer.bufferedAmount > limit * 2) {
          socket.destroy();
          return;
        }
        socket.pause();
        peer.send(data, { binary: true }, (error) => {
          if (error) socket.destroy();
          else socket.resume();
        });
      },
      close: () => peer.terminate(),
    }));
    peer.on("message", (data, binary) => {
      if (!binary || !(data instanceof ArrayBuffer)) {
        socket.destroy();
        return;
      }
      if (connection.send(new Uint8Array(data)) === 0) return;
      if (socket.writableLength > limit * 2) {
        socket.destroy();
        return;
      }
      peer.pause();
      void connection.drained().then(() => peer.resume());
    });
    socket.resume();
  });
}

function relayNativeAttach(front: WebSocket, bridgePath: string, caller: NativeCaller) {
  const peer = new WebSocket(`ws+unix://${bridgePath}:${CLI_TERMINAL_ATTACH_PATH}`, {
    headers: { "x-native-caller": Buffer.from(JSON.stringify(caller)).toString("base64url") },
    perMessageDeflate: false,
    maxPayload: 128 * 1024,
    handshakeTimeout: 1_000,
  });
  front.pause();
  const stop = () => {
    peer.terminate();
    front.terminate();
  };
  peer.on("error", stop);
  front.on("error", stop);
  peer.once("close", (code, reason) => {
    if (code === 1006) front.terminate();
    else if (code === 1005) front.close();
    else front.close(code, reason);
  });
  front.once("close", () => peer.terminate());
  peer.once("open", () => front.resume());
  for (const [from, to] of [
    [front, peer],
    [peer, front],
  ] as const) {
    from.on("message", (data, binary) => {
      if (to.readyState !== WebSocket.OPEN || to.bufferedAmount > 256 * 1024) return stop();
      from.pause();
      to.send(data, { binary }, (error) => {
        if (error) stop();
        else from.resume();
      });
    });
  }
}
