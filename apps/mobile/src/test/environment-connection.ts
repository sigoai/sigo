import {
  createDaemonRpcServer,
  createDaemonRpcSession,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";

import type { EnvironmentConnection } from "../environment/connection.ts";

function unexpected(call: string): never {
  throw new Error(`The test did not expect ${call}.`);
}

/** Environment connection whose every call fails unless the test overrides it. */
export function fakeEnvironmentConnection(
  overrides: Partial<EnvironmentConnection> = {},
): EnvironmentConnection {
  const rpc = createFakeRpcClient(({ method }) => unexpected(method));
  return {
    id: "env",
    rpc,
    guardedRpc: () => rpc,
    topic: ({ name }) => unexpected(`the ${name} topic`),
    post: async (path) => unexpected(path),
    openRecords: async (_signal, channel = "terminal") => unexpected(`${channel} records`),
    join: async () => undefined,
    ...overrides,
  };
}

/** Environment connection over an in-memory channel to an RPC server with the given handlers. */
export async function serveEnvironment(
  register: (server: DaemonRpcServer) => void,
  beforeOpen: () => void = () => {},
): Promise<EnvironmentConnection> {
  const [clientCarrier, hostCarrier] = createMemoryCarrierPair();
  const [client, host] = await Promise.all([
    openLocalSession(clientCarrier, "initiator"),
    openLocalSession(hostCarrier, "responder"),
  ]);
  register(createDaemonRpcServer(host));
  const session = createDaemonRpcSession({
    async open(options) {
      beforeOpen();
      return client.openStream(options);
    },
    isGateError: () => false,
  });
  return fakeEnvironmentConnection({ rpc: session.rpc, guardedRpc: session.guardedRpc });
}
