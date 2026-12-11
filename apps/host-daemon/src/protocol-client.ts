import { dirname } from "node:path";

import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { ContractRouterClient } from "@orpc/contract";
import {
  ENVIRONMENT_HELLO_MAX_BYTES,
  ENVIRONMENT_RPC_PATH,
  hostDaemonStatusSchema,
  type EnvironmentHello,
  type HostDaemonHolder,
  type environmentRpcContract,
} from "@sigo/environment/contract";
import { acceptEnvironmentHello } from "@sigo/environment/protocol-session";
import { WebSocket } from "ws";

import {
  ensurePrivateSocketDirectory,
  environmentSocketPath,
  resolvePrivateEnvironmentSocket,
} from "./protocol-socket-path.ts";

export { environmentSocketPath };

export async function readNativeDaemonStatus(
  stateDirectory: string,
  hello: EnvironmentHello,
  signal: AbortSignal,
): Promise<HostDaemonHolder> {
  return readDaemonStatusAt(environmentSocketPath(stateDirectory), hello, signal);
}

export async function readDaemonStatusAt(
  path: string,
  hello: EnvironmentHello,
  signal: AbortSignal,
): Promise<HostDaemonHolder> {
  ensurePrivateSocketDirectory(dirname(path));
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
    acceptEnvironmentHello(hello, await client.hello(hello, { signal }));
    return hostDaemonStatusSchema.parse(await client.status(undefined, { signal }));
  } finally {
    signal.removeEventListener("abort", abort);
    socket.close();
  }
}
