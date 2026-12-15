import {
  createDaemonRpcClient,
  EnvironmentService,
  isDaemonRpcError,
  StatusCode,
  UPDATE_CLIENT_DOMAIN_CODE,
  UPDATE_DAEMON_DOMAIN_CODE,
  type DaemonRpcClient,
  type HelloResponse,
} from "@sigo/daemon-protocol";
import {
  environmentHello,
  type EnvironmentHello,
  type EnvironmentHelloReply,
  type EnvironmentProtocol,
} from "@sigo/environment/contract";
import {
  EnvironmentHelloRefused,
  EnvironmentUpdateRequired,
} from "@sigo/environment/protocol-session";
import { openLocalSession, type Carrier } from "@sigo/secure-channel";

import { createDesktopUnixSocketCarrier } from "./unix-socket-carrier.ts";

// Replaced at build time by tsdown from `VITE_SIGO_DAEMON_PROTOCOL` (defaults to "proto"; "orpc" is explicit opt-out until SIGO-874).
declare const __SIGO_DAEMON_PROTOCOL__: string | undefined;

export type DaemonProtocol = "orpc" | "proto";

export type DesktopProtoCarrierFactory = (
  target: { stateDirectory: string },
  signal: AbortSignal,
) => Carrier | Promise<Carrier>;

export interface DesktopProtoHelloResult {
  readonly protocol: EnvironmentProtocol;
  readonly reply: EnvironmentHelloReply;
  readonly raw: HelloResponse;
}

export class InvalidProtoHelloError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidProtoHelloError";
  }
}

const FEATURE_NAME_RE = /^[a-z][a-z0-9_-]{0,63}$/;

/** Resolve the build-time daemon protocol for Desktop (defaults to `"proto"`). */
export function daemonProtocol(): DaemonProtocol {
  return typeof __SIGO_DAEMON_PROTOCOL__ === "string" && __SIGO_DAEMON_PROTOCOL__ === "orpc"
    ? "orpc"
    : "proto";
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

/** Negotiate `EnvironmentService/Hello` over an established local mux RPC client. */
export async function negotiateUnixProtoHello(
  rpc: DaemonRpcClient,
  clientHello: EnvironmentHello,
  signal: AbortSignal,
  deadlineMs = 10_000,
): Promise<DesktopProtoHelloResult> {
  let response: HelloResponse;
  try {
    response = await rpc.unary(
      EnvironmentService.method.hello,
      {
        protocolVersions: clientHello.protocolVersion,
        appVersion: clientHello.appVersion,
        features: clientHello.features,
      },
      { signal, deadlineMs },
    );
  } catch (error: unknown) {
    mapHelloRpcError(error);
  }

  if (!clientHello.protocolVersion.includes(response.protocolVersion)) {
    throw new InvalidProtoHelloError(
      `Unsupported negotiated protocol version: ${response.protocolVersion}`,
    );
  }
  const allowedClientFeatures = new Set(clientHello.features);
  for (const feature of response.features) {
    if (!FEATURE_NAME_RE.test(feature) || !allowedClientFeatures.has(feature)) {
      throw new InvalidProtoHelloError(`Unexpected negotiated feature: ${feature}`);
    }
  }
  const daemonVersions =
    response.daemon && response.daemon.protocolVersions.length > 0
      ? response.daemon.protocolVersions
      : [response.protocolVersion];
  const daemonAppVersion = response.daemon?.appVersion || response.appVersion;
  const daemonFeatures = response.daemon ? response.daemon.features : response.features;
  for (const feature of daemonFeatures) {
    if (!FEATURE_NAME_RE.test(feature)) {
      throw new InvalidProtoHelloError(`Invalid daemon feature name: ${feature}`);
    }
  }

  const protocol: EnvironmentProtocol = {
    kind: "compatible",
    protocolVersion: response.protocolVersion,
    features: [...response.features].sort(),
  };
  const reply: EnvironmentHelloReply = {
    daemon: {
      protocolVersion: daemonVersions,
      appVersion: daemonAppVersion,
      features: daemonFeatures,
    },
    result: protocol,
  };
  return { protocol, reply, raw: response };
}

/**
 * Negotiate `EnvironmentService.Hello` over the Rust daemon's local Unix socket mux for Desktop
 * `"proto"` builds (replacing SIGO-823's temporary loopback WebSocket carrier).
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
