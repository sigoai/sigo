import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { ContractRouterClient } from "@orpc/contract";
import {
  ownerDeviceResultSchema,
  type OwnerDeviceCommand,
  type OwnerDeviceResult,
} from "@sigo/access/contract";
import {
  ENVIRONMENT_HELLO_MAX_BYTES,
  ENVIRONMENT_RPC_PATH,
  HOST_DAEMON_DIAGNOSTICS_FEATURE,
  OWNER_DEVICE_COMMAND_FEATURE,
  hostDaemonDiagnosticsSchema,
  hostDaemonStatusSchema,
  type EnvironmentHello,
  type HostDaemonDiagnostics,
  type HostDaemonHolder,
} from "@sigo/environment/contract";
import { acceptEnvironmentHello } from "@sigo/environment/protocol-session";
import { WebSocket } from "ws";

import {
  CLI_AGENT_FEATURE,
  agentRecordSchema,
  type AgentCall,
  type AgentRecord,
} from "./cli-agent-contract.ts";
import {
  CLI_TERMINAL_WRITE_FEATURE,
  terminalWriteResultSchema,
  type TerminalWriteCall,
  type TerminalWriteResult,
} from "./cli-terminal-write-contract.ts";
import {
  CLI_WORKBENCH_FEATURE,
  cliWorkbenchReplySchema,
  type CliWorkbenchOperation,
  type CliWorkbenchReply,
} from "./cli-workbench-contract.ts";
import { NATIVE_OPERATION_APPROVAL_FEATURE } from "./native-caller.ts";
import type { nativeProtocolContract } from "./native-protocol-contract.ts";
import {
  environmentSocketPath,
  resolvePrivateEnvironmentSocket,
  UnsafeNativeSocket,
} from "./protocol-socket-path.ts";
import {
  REMOTE_COMPUTER_FEATURE,
  remoteComputerCommandSchema,
  remoteComputerResultSchema,
  isRemoteComputerWrite,
  type RemoteComputerCommand,
  type RemoteComputerResult,
} from "./remote-computer-contract.ts";
import { MAX_INTERNAL_BODY_BYTES } from "./worker-transport.ts";

export { environmentSocketPath, UnsafeNativeSocket };

export function inspectNativeDaemonSocket(stateDirectory: string): void {
  resolvePrivateEnvironmentSocket(environmentSocketPath(stateDirectory));
}

interface NativeDaemonDiagnosticsResult {
  holder: HostDaemonHolder;
  appVersion: string;
  protocolVersion: number;
  diagnostics: HostDaemonDiagnostics | null | undefined;
}

export function readNativeDaemonStatus(
  stateDirectory: string,
  hello: EnvironmentHello,
  signal: AbortSignal,
): Promise<HostDaemonHolder>;
export function readNativeDaemonStatus(
  stateDirectory: string,
  hello: EnvironmentHello,
  signal: AbortSignal,
  options: { diagnostics: true },
): Promise<NativeDaemonDiagnosticsResult>;
export async function readNativeDaemonStatus(
  stateDirectory: string,
  hello: EnvironmentHello,
  signal: AbortSignal,
  options?: { diagnostics: true },
): Promise<HostDaemonHolder | NativeDaemonDiagnosticsResult> {
  const status = await requestNativeStatus(
    environmentSocketPath(stateDirectory),
    hello,
    signal,
    options?.diagnostics === true,
  );
  return options ? status : status.holder;
}

export async function readNativeDaemonVersion(
  stateDirectory: string,
  hello: EnvironmentHello,
  signal: AbortSignal,
): Promise<{ appVersion: string; holder: HostDaemonHolder }> {
  const { appVersion, holder } = await requestNativeStatus(
    environmentSocketPath(stateDirectory),
    hello,
    signal,
    false,
  );
  return { appVersion, holder };
}

export async function readDaemonVersionAt(
  path: string,
  hello: EnvironmentHello,
  signal: AbortSignal,
): Promise<{ appVersion: string; holder: HostDaemonHolder }> {
  const { appVersion, holder } = await requestNativeStatus(path, hello, signal, false);
  return { appVersion, holder };
}

export { agentCallSchema } from "./cli-agent-contract.ts";
export { cliWorkbenchOperationSchema } from "./cli-workbench-contract.ts";
export { agentOperationSchema } from "./cli-agent-contract.ts";
export { remoteComputerActionSchema } from "./remote-computer-contract.ts";

export type {
  RemoteComputerAction,
  RemoteComputerCommand,
  RemoteComputerRouting,
  RemoteComputerRejection,
  RemoteComputerError,
  RemoteComputerResult,
} from "./remote-computer-contract.ts";

export {
  type CliWorkbenchCatalog,
  type CliWorkbenchOperation,
  type CliWorkbenchReply,
} from "./cli-workbench-contract.ts";

export class NativeRemoteComputerUnavailable extends Error {}
export class NativeWorkbenchUnavailable extends Error {}

export function requestNativeOwnerWorkbench(
  stateDirectory: string,
  hello: EnvironmentHello,
  operation: CliWorkbenchOperation,
  signal: AbortSignal,
): Promise<CliWorkbenchReply> {
  return withNativeClient(
    environmentSocketPath(stateDirectory),
    signal,
    MAX_INTERNAL_BODY_BYTES,
    async (client) => {
      const descriptor = {
        ...hello,
        features: [...new Set([...hello.features, CLI_WORKBENCH_FEATURE])],
      };
      const protocol = acceptEnvironmentHello(
        descriptor,
        await client.hello(descriptor, { signal }),
      );
      if (!protocol.features.includes(CLI_WORKBENCH_FEATURE))
        throw new NativeWorkbenchUnavailable();
      return cliWorkbenchReplySchema.parse(await client.ownerWorkbench(operation, { signal }));
    },
  );
}

export function requestNativeRemoteComputer(
  stateDirectory: string,
  hello: EnvironmentHello,
  command: RemoteComputerCommand,
  signal: AbortSignal,
): Promise<RemoteComputerResult> {
  const input = remoteComputerCommandSchema.parse(command);
  return withNativeClient(
    environmentSocketPath(stateDirectory),
    signal,
    MAX_INTERNAL_BODY_BYTES,
    async (client) => {
      const descriptor = {
        ...hello,
        features: [
          ...new Set([
            ...hello.features,
            REMOTE_COMPUTER_FEATURE,
            ...(isRemoteComputerWrite(command) ? [NATIVE_OPERATION_APPROVAL_FEATURE] : []),
            ...(command.action === "workbench" ? [CLI_WORKBENCH_FEATURE] : []),
          ]),
        ],
      };
      const protocol = acceptEnvironmentHello(descriptor, await client.hello(descriptor));
      if (
        !protocol.features.includes(REMOTE_COMPUTER_FEATURE) ||
        (isRemoteComputerWrite(command) &&
          !protocol.features.includes(NATIVE_OPERATION_APPROVAL_FEATURE))
      )
        throw new NativeRemoteComputerUnavailable();
      if (command.action === "workbench" && !protocol.features.includes(CLI_WORKBENCH_FEATURE))
        throw new NativeWorkbenchUnavailable();
      // Closing the private socket cancels its peer calls. Sending a second abort frame can race the close.
      return remoteComputerResultSchema.parse(await client.remoteComputer(input));
    },
  );
}

export {
  TERMINAL_WRITE_TIMEOUT_MS,
  terminalWriteCallSchema,
  terminalWriteOperationSchema,
  type TerminalWriteCall,
  type TerminalWriteError,
  type TerminalWriteOperation,
  type TerminalWriteResult,
} from "./cli-terminal-write-contract.ts";

export class NativeTerminalWriteUnavailable extends Error {}

export function requestNativeTerminalWrite(
  stateDirectory: string,
  hello: EnvironmentHello,
  call: TerminalWriteCall,
  signal: AbortSignal,
): Promise<TerminalWriteResult> {
  return withNativeClient(
    environmentSocketPath(stateDirectory),
    signal,
    MAX_INTERNAL_BODY_BYTES,
    async (client) => {
      const descriptor = {
        ...hello,
        features: [...new Set([...hello.features, CLI_TERMINAL_WRITE_FEATURE])],
      };
      const protocol = acceptEnvironmentHello(
        descriptor,
        await client.hello(descriptor, { signal }),
      );
      if (!protocol.features.includes(CLI_TERMINAL_WRITE_FEATURE))
        throw new NativeTerminalWriteUnavailable();
      signal.throwIfAborted();
      try {
        return terminalWriteResultSchema.parse(await client.terminalWrite(call, { signal }));
      } catch {
        // A disconnect may follow a delivered write. The invocation must never be repeated automatically.
        return { kind: "terminal_error", code: "outcome_unknown" };
      }
    },
  );
}

export class NativeAgentUnavailable extends Error {}

export function requestNativeAgent(
  stateDirectory: string,
  hello: EnvironmentHello,
  call: AgentCall,
  signal: AbortSignal,
  record: (value: AgentRecord) => void | boolean,
): Promise<void> {
  return withNativeClient(
    environmentSocketPath(stateDirectory),
    signal,
    MAX_INTERNAL_BODY_BYTES,
    async (client) => {
      const guarded =
        call.scope === "remote" &&
        (call.operation.action === "reply" || call.operation.action === "stop");
      const descriptor = {
        ...hello,
        features: [
          ...new Set([
            ...hello.features,
            CLI_AGENT_FEATURE,
            ...(guarded ? [NATIVE_OPERATION_APPROVAL_FEATURE] : []),
          ]),
        ],
      };
      const protocol = acceptEnvironmentHello(
        descriptor,
        await client.hello(descriptor, { signal }),
      );
      if (
        !protocol.features.includes(CLI_AGENT_FEATURE) ||
        (guarded && !protocol.features.includes(NATIVE_OPERATION_APPROVAL_FEATURE))
      )
        throw new NativeAgentUnavailable();
      const records = await client.agentCommand(call, { signal });
      for await (const value of records) {
        if (record(agentRecordSchema.parse(value)) === false) break;
      }
    },
  );
}

export class NativeDeviceManagementUnavailable extends Error {}

export function requestNativeOwnerDevice(
  stateDirectory: string,
  hello: EnvironmentHello,
  command: OwnerDeviceCommand,
  signal: AbortSignal,
): Promise<OwnerDeviceResult> {
  return withNativeClient(
    environmentSocketPath(stateDirectory),
    signal,
    MAX_INTERNAL_BODY_BYTES,
    async (client) => {
      const descriptor = {
        ...hello,
        features: [
          ...new Set([
            ...hello.features,
            OWNER_DEVICE_COMMAND_FEATURE,
            ...(command.action !== "list" ? [NATIVE_OPERATION_APPROVAL_FEATURE] : []),
          ]),
        ],
      };
      const protocol = acceptEnvironmentHello(
        descriptor,
        await client.hello(descriptor, { signal }),
      );
      if (
        !protocol.features.includes(OWNER_DEVICE_COMMAND_FEATURE) ||
        (command.action !== "list" &&
          !protocol.features.includes(NATIVE_OPERATION_APPROVAL_FEATURE))
      )
        throw new NativeDeviceManagementUnavailable();
      return ownerDeviceResultSchema.parse(await client.ownerDevice(command, { signal }));
    },
  );
}

export function readNativeDaemonDiagnostics(
  stateDirectory: string,
  hello: EnvironmentHello,
  signal: AbortSignal,
): Promise<HostDaemonDiagnostics> {
  return withNativeClient(
    environmentSocketPath(stateDirectory),
    signal,
    ENVIRONMENT_HELLO_MAX_BYTES,
    async (client) => {
      const descriptor = {
        ...hello,
        features: [...new Set([...hello.features, HOST_DAEMON_DIAGNOSTICS_FEATURE])],
      };
      const protocol = acceptEnvironmentHello(
        descriptor,
        await client.hello(descriptor, { signal }),
      );
      if (!protocol.features.includes(HOST_DAEMON_DIAGNOSTICS_FEATURE))
        throw new NativeDiagnosticsUnavailable();
      return hostDaemonDiagnosticsSchema.parse(await client.diagnostics(undefined, { signal }));
    },
  );
}

export class NativeDiagnosticsUnavailable extends Error {}

async function requestNativeStatus(
  path: string,
  hello: EnvironmentHello,
  signal: AbortSignal,
  requestDiagnostics: boolean,
): Promise<NativeDaemonDiagnosticsResult> {
  return withNativeClient(path, signal, ENVIRONMENT_HELLO_MAX_BYTES, async (client) => {
    const descriptor = requestDiagnostics
      ? { ...hello, features: [...new Set([...hello.features, HOST_DAEMON_DIAGNOSTICS_FEATURE])] }
      : hello;
    const reply = await client.hello(descriptor, { signal });
    const protocol = acceptEnvironmentHello(descriptor, reply);
    const holder = hostDaemonStatusSchema.parse(await client.status(undefined, { signal }));
    const diagnostics =
      requestDiagnostics && protocol.features.includes(HOST_DAEMON_DIAGNOSTICS_FEATURE)
        ? await client
            .diagnostics(undefined, { signal })
            .then((value) => hostDaemonDiagnosticsSchema.parse(value))
            .catch(() => null)
        : undefined;
    return {
      holder,
      appVersion: reply.daemon.appVersion,
      protocolVersion: protocol.protocolVersion,
      diagnostics,
    };
  });
}

/** Application calls exposed on the private native socket after negotiation. */
export type NativeApplicationProcedure = Exclude<keyof typeof nativeProtocolContract, "hello">;

type NativeClient = ContractRouterClient<typeof nativeProtocolContract>;

async function withNativeClient<T>(
  path: string,
  signal: AbortSignal,
  maxPayload: number,
  run: (client: NativeClient) => Promise<T>,
): Promise<T> {
  resolvePrivateEnvironmentSocket(path);
  signal.throwIfAborted();
  const socket = new WebSocket(`ws+unix://${path}:${ENVIRONMENT_RPC_PATH}`, {
    perMessageDeflate: false,
    maxPayload,
  });
  // The link handles close; ws also emits error for failures before the upgrade.
  socket.on("error", () => undefined);
  const abort = () => socket.terminate();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const client: NativeClient = createORPCClient(
      new RPCLink({
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ws implements the events and frames used by the oRPC adapter with different DOM overloads.
        websocket: socket as unknown as globalThis.WebSocket,
      }),
    );
    return await run(client);
  } finally {
    signal.removeEventListener("abort", abort);
    socket.terminate();
  }
}

export {
  CLI_TERMINAL_MOUNT_ID,
  openNativeTerminalAttach,
  terminalAttachStatusSchema,
  type NativeTerminalAttachment,
  type TerminalAttachCall,
  type TerminalAttachStatus,
} from "./cli-terminal-client.ts";
