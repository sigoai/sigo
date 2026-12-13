import { chmod, lstat, mkdir, readlink, unlink } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";

import { implement, ORPCError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/ws";
import type { OwnerDeviceCommand, OwnerDeviceResult } from "@sigo/access/contract";
import {
  ENVIRONMENT_HELLO_MAX_BYTES,
  ENVIRONMENT_RPC_PATH,
  HOST_DAEMON_DIAGNOSTICS_FEATURE,
  OWNER_DEVICE_COMMAND_FEATURE,
  type EnvironmentHello,
  type EnvironmentProtocol,
  type HostDaemonDiagnostics,
  type HostDaemonHolder,
} from "@sigo/environment/contract";
import { type WebSocket, WebSocketServer } from "ws";

import { CLI_AGENT_FEATURE, agentCallTimeout } from "./cli-agent-contract.ts";
import type { AgentProcedure } from "./cli-agent-remote.ts";
import {
  CLI_TERMINAL_WRITE_FEATURE,
  TERMINAL_WRITE_TIMEOUT_MS,
  type TerminalWriteCall,
  type TerminalWriteResult,
} from "./cli-terminal-write-contract.ts";
import {
  CLI_WORKBENCH_FEATURE,
  type CliWorkbenchOperation,
  type CliWorkbenchReply,
} from "./cli-workbench-contract.ts";
import {
  CLI_TERMINAL_ATTACH_PATH,
  NATIVE_OPERATION_APPROVAL_FEATURE,
  type NativeCaller,
} from "./native-caller.ts";
import { nativeProtocolContract } from "./native-protocol-contract.ts";
import { privatePeerHttp } from "./peer-http.ts";
import { replyToHello } from "./protocol-http.ts";
import {
  ensurePrivateSocketDirectory,
  environmentSocketPath,
  isSocketGeneration,
} from "./protocol-socket-path.ts";
import {
  REMOTE_COMPUTER_FEATURE,
  type RemoteComputerCommand,
  type RemoteComputerResult,
} from "./remote-computer-contract.ts";

interface ConnectionContext {
  caller: NativeCaller;
  helloReceived: boolean;
  lifetime: AbortSignal;
  protocol?: EnvironmentProtocol;
}

export interface NativeProcedures {
  legacyBridge?: boolean;
  terminalWrite?:
    | ((
        call: TerminalWriteCall,
        caller: NativeCaller,
        signal: AbortSignal,
      ) => Promise<TerminalWriteResult>)
    | undefined;
  ownerAttach?: ((peer: WebSocket, caller: NativeCaller) => void) | undefined;
  agentCommand?: AgentProcedure | undefined;
  remoteComputer?:
    | ((command: RemoteComputerCommand, caller: NativeCaller) => Promise<RemoteComputerResult>)
    | undefined;
  ownerWorkbench?:
    | ((
        operation: CliWorkbenchOperation,
        signal: AbortSignal,
        caller: NativeCaller,
      ) => Promise<CliWorkbenchReply>)
    | undefined;
  diagnostics?: (() => Promise<HostDaemonDiagnostics>) | undefined;
  ownerDevice?:
    | ((
        command: OwnerDeviceCommand,
        caller: NativeCaller,
      ) => OwnerDeviceResult | Promise<OwnerDeviceResult>)
    | undefined;
}

function nativeHandler(
  daemon: EnvironmentHello,
  holder: HostDaemonHolder,
  {
    agentCommand,
    diagnostics,
    ownerDevice,
    ownerWorkbench,
    remoteComputer,
    terminalWrite,
  }: NativeProcedures,
) {
  const rpc = implement(nativeProtocolContract).$context<ConnectionContext>();
  return new RPCHandler(
    rpc.router({
      hello: rpc.hello.handler(({ input, context }) => {
        if (context.helloReceived)
          throw new ORPCError("CONFLICT", { message: "Hello already exchanged." });
        context.helloReceived = true;
        const reply = replyToHello(daemon, input);
        if (reply.result.kind === "compatible") context.protocol = reply.result;
        return reply;
      }),
      status: rpc.status.handler(({ context }) => {
        if (!context.protocol)
          throw new ORPCError("PRECONDITION_FAILED", {
            message: "Complete a compatible hello first.",
          });
        return holder;
      }),
      diagnostics: rpc.diagnostics.handler(({ context }) => {
        if (!diagnostics || !context.protocol?.features.includes(HOST_DAEMON_DIAGNOSTICS_FEATURE))
          throw new ORPCError("PRECONDITION_FAILED", {
            message: "Negotiate Host daemon diagnostics first.",
          });
        return diagnostics();
      }),
      remoteComputer: rpc.remoteComputer.handler(({ input, context }) => {
        if (!remoteComputer || !context.protocol?.features.includes(REMOTE_COMPUTER_FEATURE))
          throw new ORPCError("PRECONDITION_FAILED", {
            message: "Negotiate remote Computer access first.",
          });
        return remoteComputer(input, context.caller);
      }),
      ownerWorkbench: rpc.ownerWorkbench.handler(({ input, context, signal }) => {
        if (!ownerWorkbench || !context.protocol?.features.includes(CLI_WORKBENCH_FEATURE))
          throw new ORPCError("PRECONDITION_FAILED", {
            message: "Negotiate Local owner workbench access first.",
          });
        const timeout = AbortSignal.timeout(10_000);
        return ownerWorkbench(
          input,
          signal ? AbortSignal.any([timeout, signal]) : timeout,
          context.caller,
        );
      }),
      agentCommand: rpc.agentCommand.handler(({ input, context, signal }) => {
        if (!agentCommand || !context.protocol?.features.includes(CLI_AGENT_FEATURE))
          throw new ORPCError("PRECONDITION_FAILED", {
            message: "Negotiate CLI Agent access first.",
          });
        return agentCommand(
          input,
          AbortSignal.any([
            context.lifetime,
            ...(signal ? [signal] : []),
            AbortSignal.timeout(agentCallTimeout(input)),
          ]),
          context.caller,
        );
      }),
      terminalWrite: rpc.terminalWrite.handler(({ input, context, signal }) => {
        if (!terminalWrite || !context.protocol?.features.includes(CLI_TERMINAL_WRITE_FEATURE))
          throw new ORPCError("PRECONDITION_FAILED", {
            message: "Negotiate Terminal writes first.",
          });
        return terminalWrite(
          input,
          context.caller,
          AbortSignal.any([
            context.lifetime,
            ...(signal ? [signal] : []),
            AbortSignal.timeout(TERMINAL_WRITE_TIMEOUT_MS),
          ]),
        );
      }),
      ownerDevice: rpc.ownerDevice.handler(({ input, context }) => {
        if (!ownerDevice || !context.protocol?.features.includes(OWNER_DEVICE_COMMAND_FEATURE))
          throw new ORPCError("PRECONDITION_FAILED", {
            message: "Negotiate Local owner device management first.",
          });
        return ownerDevice(input, context.caller);
      }),
    }),
  );
}

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function preparePath(path: string) {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  ensurePrivateSocketDirectory(directory);
  const previous = await lstat(path).catch((error: unknown) => {
    if (!missing(error)) throw error;
  });
  if (!previous) return;
  const owned = previous.uid === process.getuid?.();
  const wasGeneration = previous.isSymbolicLink() && isSocketGeneration(path, await readlink(path));
  if (!owned || (!previous.isSocket() && !wasGeneration))
    throw new Error("The Computer service endpoint must be an owned socket.");
  // The daemon holds this state directory's instance lock, so the prior endpoint is stale.
  await unlink(path);
}

export async function startProtocolSocket(
  stateDirectory: string,
  daemon: EnvironmentHello,
  holder: HostDaemonHolder,
  procedures: NativeProcedures = {},
): Promise<() => Promise<void>> {
  return startProtocolSocketAt(environmentSocketPath(stateDirectory), daemon, holder, procedures);
}

export async function startProtocolSocketAt(
  path: string,
  daemon: EnvironmentHello,
  holder: HostDaemonHolder,
  procedures: NativeProcedures = {},
): Promise<() => Promise<void>> {
  await preparePath(path);
  const server = createServer((_request, response) => response.writeHead(404).end());
  const listener = await privatePeerHttp(server, path);
  const connections = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: ENVIRONMENT_HELLO_MAX_BYTES,
  });
  const attachments = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 128 * 1024,
  });
  const features = [
    ...new Set([
      ...daemon.features,
      ...(!procedures.legacyBridge ? [NATIVE_OPERATION_APPROVAL_FEATURE] : []),
      ...(procedures.terminalWrite ? [CLI_TERMINAL_WRITE_FEATURE] : []),
      ...(procedures.agentCommand ? [CLI_AGENT_FEATURE] : []),
      ...(procedures.diagnostics ? [HOST_DAEMON_DIAGNOSTICS_FEATURE] : []),
      ...(procedures.remoteComputer ? [REMOTE_COMPUTER_FEATURE] : []),
      ...(procedures.ownerWorkbench ? [CLI_WORKBENCH_FEATURE] : []),
      ...(procedures.ownerDevice ? [OWNER_DEVICE_COMMAND_FEATURE] : []),
    ]),
  ];
  const handler = nativeHandler({ ...daemon, features }, holder, procedures);
  let ready = false;
  server.on("upgrade", (request, socket, head) => {
    const caller = listener.caller(request.socket);
    if (ready && request.url === CLI_TERMINAL_ATTACH_PATH && procedures.ownerAttach) {
      attachments.handleUpgrade(request, socket, head, (peer) => {
        procedures.ownerAttach?.(peer, caller);
      });
      return;
    }
    if (!ready || request.url !== ENVIRONMENT_RPC_PATH) {
      socket.destroy();
      return;
    }
    connections.handleUpgrade(request, socket, head, (peer) => {
      const lifetime = new AbortController();
      peer.once("close", () => lifetime.abort());
      void handler
        .upgrade(peer, { context: { caller, helloReceived: false, lifetime: lifetime.signal } })
        .catch(() => peer.terminate());
    });
  });

  async function stop() {
    ready = false;
    for (const peer of connections.clients) peer.terminate();
    await new Promise<void>((resolve) => connections.close(() => resolve()));
    for (const peer of attachments.clients) peer.terminate();
    await new Promise<void>((resolve) => attachments.close(() => resolve()));
    await listener.stop();
  }

  try {
    await listener.start();
    await chmod(path, 0o600);
    ready = true;
  } catch (error) {
    await stop();
    throw error;
  }
  return stop;
}
