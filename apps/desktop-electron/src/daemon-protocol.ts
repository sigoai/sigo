import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import type { EnvironmentHello } from "@sigo/environment/contract";
import {
  InvalidProtoHelloError,
  negotiateProtoEnvironmentHello,
  type ProtoHelloResult,
} from "@sigo/environment/proto-hello";

export { InvalidProtoHelloError };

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
