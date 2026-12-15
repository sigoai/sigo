import {
  createDaemonRpcClient,
  EnvironmentService,
  isDaemonRpcError,
  StatusCode,
  UPDATE_CLIENT_DOMAIN_CODE,
  UPDATE_DAEMON_DOMAIN_CODE,
  type HelloResponse,
} from "@sigo/daemon-protocol";
import { openLocalSession, type Carrier, type Session } from "@sigo/secure-channel";

import type { EnvironmentHello, EnvironmentHelloReply, EnvironmentProtocol } from "../protocol.ts";
import {
  acceptEnvironmentHello,
  EnvironmentHelloRefused,
  EnvironmentUpdateRequired,
} from "./protocol-session.ts";

export type DaemonProtocolMode = "orpc" | "proto";

export function parseDaemonProtocol(value: string | undefined): DaemonProtocolMode {
  return value === "proto" ? "proto" : "orpc";
}

export interface ProtoHelloResult {
  readonly protocol: EnvironmentProtocol;
  readonly reply: EnvironmentHelloReply;
  readonly raw: HelloResponse;
}

function mapHelloRpcError(error: unknown): never {
  if (isDaemonRpcError(error)) {
    const daemonVersion = error.details["daemon_version"] || undefined;
    if (error.domainCode === UPDATE_CLIENT_DOMAIN_CODE) {
      throw new EnvironmentUpdateRequired("update_client", daemonVersion);
    }
    if (error.domainCode === UPDATE_DAEMON_DOMAIN_CODE) {
      throw new EnvironmentUpdateRequired("update_daemon", daemonVersion);
    }
    if (error.status === StatusCode.UNIMPLEMENTED) {
      throw new EnvironmentUpdateRequired("update_daemon", daemonVersion);
    }
    if (
      error.status === StatusCode.PERMISSION_DENIED ||
      error.status === StatusCode.UNAUTHENTICATED
    ) {
      throw new EnvironmentHelloRefused(403);
    }
  }
  throw error;
}

/** Negotiate Environment `hello` over an established mux Session using `@sigo/daemon-protocol`. */
export async function exchangeProtoEnvironmentHello(
  session: Session,
  hello: EnvironmentHello,
  signal: AbortSignal,
): Promise<ProtoHelloResult> {
  const client = createDaemonRpcClient(session, { acceptServerStreams: false });
  let response: HelloResponse;
  try {
    response = await client.unary(
      EnvironmentService.method.hello,
      {
        protocolVersions: hello.protocolVersion,
        appVersion: hello.appVersion,
        features: hello.features,
      },
      { signal, deadlineMs: 10_000 },
    );
  } catch (error) {
    mapHelloRpcError(error);
  } finally {
    client.dispose();
  }

  const daemonVersions =
    response.daemon && response.daemon.protocolVersions.length > 0
      ? response.daemon.protocolVersions
      : [response.protocolVersion];
  const daemonAppVersion = response.daemon?.appVersion || response.appVersion;
  const daemonFeatures = response.daemon ? response.daemon.features : response.features;

  const reply: EnvironmentHelloReply = {
    daemon: {
      protocolVersion: daemonVersions,
      appVersion: daemonAppVersion,
      features: daemonFeatures,
    },
    result: {
      kind: "compatible",
      protocolVersion: response.protocolVersion,
      features: response.features,
    },
  };
  const protocol = acceptEnvironmentHello(hello, reply);
  return { protocol, reply, raw: response };
}

/** Open a short-lived local mux session on `openCarrier` to negotiate `hello`. */
export async function requestProtoEnvironmentHello(
  openCarrier: (signal: AbortSignal) => Carrier | Promise<Carrier>,
  hello: EnvironmentHello,
  signal: AbortSignal,
): Promise<EnvironmentHelloReply> {
  const carrier = await openCarrier(signal);
  const session = await openLocalSession(carrier, "initiator");
  try {
    const { reply } = await exchangeProtoEnvironmentHello(session, hello, signal);
    return reply;
  } finally {
    session.close();
  }
}

export {
  CORE_UNAVAILABLE_DOMAIN_CODE,
  decodeProtoEnvironmentDirectory,
  decodeProtoEnvironmentStreamEvent,
  openProtoEnvironmentStream,
  ProtoCoreUnavailableError,
  streamProtoEnvironment,
} from "./proto-stream.ts";
