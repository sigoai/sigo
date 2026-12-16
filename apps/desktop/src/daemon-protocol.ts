import { createDaemonRpcClient, type DaemonRpcClient } from "@sigo/daemon-protocol";
import { environmentHello, type EnvironmentHello } from "@sigo/environment/contract";
import {
  InvalidProtoHelloError,
  negotiateProtoEnvironmentHello,
  type ProtoHelloResult,
} from "@sigo/environment/proto-hello";
import { openLocalSession, type Carrier } from "@sigo/secure-channel";

import { createDesktopUnixSocketCarrier } from "./unix-socket-carrier.ts";

export { InvalidProtoHelloError };

export type DesktopProtoCarrierFactory = (
  target: { stateDirectory: string },
  signal: AbortSignal,
) => Carrier | Promise<Carrier>;

export type DesktopProtoHelloResult = ProtoHelloResult;

/** Negotiate `EnvironmentService/Hello` over an established local mux RPC client. */
export function negotiateUnixProtoHello(
  rpc: DaemonRpcClient,
  clientHello: EnvironmentHello,
  signal: AbortSignal,
  deadlineMs = 10_000,
): Promise<DesktopProtoHelloResult> {
  return negotiateProtoEnvironmentHello(rpc, clientHello, signal, deadlineMs);
}

/**
 * Negotiate `EnvironmentService.Hello` over the Rust daemon's local Unix socket mux for Desktop.
 */
export async function negotiateDesktopProtoHello(
  target: { stateDirectory: string },
  appVersion: string,
  signal: AbortSignal,
  openCarrier: DesktopProtoCarrierFactory = ({ stateDirectory }, active) =>
    createDesktopUnixSocketCarrier(stateDirectory, active),
): Promise<DesktopProtoHelloResult> {
  const carrier = await openCarrier(target, signal);
  const session = await openLocalSession(carrier, "initiator");
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    return await negotiateUnixProtoHello(rpc, environmentHello(appVersion), signal);
  } finally {
    rpc.dispose();
    session.close();
  }
}
