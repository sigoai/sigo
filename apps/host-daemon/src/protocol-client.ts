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

import type { nativeProtocolContract } from "./native-protocol-contract.ts";
import {
  environmentSocketPath,
  resolvePrivateEnvironmentSocket,
  UnsafeNativeSocket,
} from "./protocol-socket-path.ts";
import {
  REMOTE_COMPUTER_FEATURE,
  remoteComputerResultSchema,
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

export type {
  RemoteComputerCommand,
  RemoteComputerError,
  RemoteComputerResult,
} from "./remote-computer-contract.ts";

export class NativeRemoteComputerUnavailable extends Error {}

export function requestNativeRemoteComputer(
  stateDirectory: string,
  hello: EnvironmentHello,
  command: RemoteComputerCommand,
  signal: AbortSignal,
): Promise<RemoteComputerResult> {
  return withNativeClient(
    environmentSocketPath(stateDirectory),
    signal,
    MAX_INTERNAL_BODY_BYTES,
    async (client) => {
      const descriptor = {
        ...hello,
        features: [...new Set([...hello.features, REMOTE_COMPUTER_FEATURE])],
      };
      const protocol = acceptEnvironmentHello(
        descriptor,
        await client.hello(descriptor, { signal }),
      );
      if (!protocol.features.includes(REMOTE_COMPUTER_FEATURE))
        throw new NativeRemoteComputerUnavailable();
      return remoteComputerResultSchema.parse(await client.remoteComputer(command, { signal }));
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
        features: [...new Set([...hello.features, OWNER_DEVICE_COMMAND_FEATURE])],
      };
      const protocol = acceptEnvironmentHello(
        descriptor,
        await client.hello(descriptor, { signal }),
      );
      if (!protocol.features.includes(OWNER_DEVICE_COMMAND_FEATURE))
        throw new NativeDeviceManagementUnavailable();
      return ownerDeviceResultSchema.parse(await client.ownerDevice(command, { signal }));
    },
  );
}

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
