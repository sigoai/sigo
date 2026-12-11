import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { ContractRouterClient } from "@orpc/contract";
import {
  ENVIRONMENT_HELLO_MAX_BYTES,
  ENVIRONMENT_RPC_PATH,
  HOST_DAEMON_DIAGNOSTICS_FEATURE,
  hostDaemonDiagnosticsSchema,
  hostDaemonStatusSchema,
  type EnvironmentHello,
  type HostDaemonDiagnostics,
  type HostDaemonHolder,
  type environmentRpcContract,
} from "@sigo/environment/contract";
import { acceptEnvironmentHello } from "@sigo/environment/protocol-session";
import { WebSocket } from "ws";

import {
  environmentSocketPath,
  resolvePrivateEnvironmentSocket,
  UnsafeNativeSocket,
} from "./protocol-socket-path.ts";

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

export async function readDaemonStatusAt(
  path: string,
  hello: EnvironmentHello,
  signal: AbortSignal,
): Promise<HostDaemonHolder> {
  const { holder } = await requestNativeStatus(path, hello, signal, false);
  return holder;
}

async function requestNativeStatus(
  path: string,
  hello: EnvironmentHello,
  signal: AbortSignal,
  requestDiagnostics: boolean,
): Promise<NativeDaemonDiagnosticsResult> {
  resolvePrivateEnvironmentSocket(path);
  signal.throwIfAborted();
  const socket = new WebSocket(`ws+unix://${path}:${ENVIRONMENT_RPC_PATH}`, {
    perMessageDeflate: false,
    maxPayload: ENVIRONMENT_HELLO_MAX_BYTES,
  });
  // The link handles close; ws also emits error for failures before the upgrade.
  socket.on("error", () => undefined);
  const abort = () => socket.terminate();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const client: ContractRouterClient<typeof environmentRpcContract> = createORPCClient(
      new RPCLink({
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ws implements the events and frames used by the oRPC adapter with different DOM overloads.
        websocket: socket as unknown as globalThis.WebSocket,
      }),
    );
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
  } finally {
    signal.removeEventListener("abort", abort);
    socket.terminate();
  }
}
