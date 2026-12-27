import {
  createDaemonRpcClient,
  DOMAIN_CODES,
  EnvironmentService,
  isDaemonRpcError,
  StatusCode,
  type DaemonRpcClient,
  type HelloResponse,
} from "@sigo/daemon-protocol";
import { openLocalSession, type Carrier, type Session } from "@sigo/secure-channel";

import type { EnvironmentHello, EnvironmentHelloReply, EnvironmentProtocol } from "../protocol.ts";
import {
  acceptEnvironmentHello,
  EnvironmentHelloRefused,
  EnvironmentUpdateRequired,
} from "./protocol-session.ts";

export interface ProtoHelloResult {
  readonly protocol: EnvironmentProtocol;
  readonly reply: EnvironmentHelloReply;
  readonly raw: HelloResponse;
}

export class InvalidProtoHelloError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "InvalidProtoHelloError";
  }
}

export function mapHelloRpcError(error: unknown): never {
  if (isDaemonRpcError(error)) {
    const daemonVersion = error.details["daemon_version"] || undefined;
    if (error.domainCode === DOMAIN_CODES.UPDATE_CLIENT) {
      throw new EnvironmentUpdateRequired("update_client", daemonVersion);
    }
    if (error.domainCode === DOMAIN_CODES.UPDATE_DAEMON) {
      const canUpdate = error.details["can_update"] === "true";
      throw new EnvironmentUpdateRequired("update_daemon", daemonVersion, canUpdate);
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

/** Negotiate Environment `hello` over an existing `@sigo/daemon-protocol` RPC client. */
export async function negotiateProtoEnvironmentHello(
  client: DaemonRpcClient,
  hello: EnvironmentHello,
  signal: AbortSignal,
  deadlineMs = 10_000,
): Promise<ProtoHelloResult> {
  let response: HelloResponse;
  try {
    response = await client.unary(
      EnvironmentService.method.hello,
      {
        protocolVersions: hello.protocolVersion,
        appVersion: hello.appVersion,
        features: hello.features,
      },
      { signal, deadlineMs },
    );
  } catch (error) {
    mapHelloRpcError(error);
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
      features: [...response.features].sort(),
    },
  };
  let protocol: EnvironmentProtocol;
  try {
    protocol = acceptEnvironmentHello(hello, reply);
  } catch (error) {
    if (error instanceof EnvironmentUpdateRequired) throw error;
    throw new InvalidProtoHelloError("Invalid Environment protocol negotiation.", { cause: error });
  }
  return { protocol, reply, raw: response };
}

/** Negotiate Environment `hello` over an established mux Session using `@sigo/daemon-protocol`. */
export async function exchangeProtoEnvironmentHello(
  session: Session,
  hello: EnvironmentHello,
  signal: AbortSignal,
): Promise<ProtoHelloResult> {
  const client = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    return await negotiateProtoEnvironmentHello(client, hello, signal);
  } finally {
    client.dispose();
  }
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

export { decodeProtoAccountLinkStatus } from "./proto-access-mappers.ts";
export {
  decodeProtoEnvironmentDirectory,
  decodeProtoEnvironmentStreamEvent,
  openProtoEnvironmentStream,
  ProtoCoreUnavailableError,
  streamProtoEnvironment,
} from "./proto-stream.ts";
