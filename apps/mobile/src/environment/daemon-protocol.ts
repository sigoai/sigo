import {
  environmentHello,
  type EnvironmentHello,
  type EnvironmentProtocol,
} from "@sigo/environment/contract";
import type { Session } from "@sigo/secure-channel";

import appConfig from "../../app.json";

export type DaemonProtocol = "orpc" | "proto";

/**
 * Build-time daemon protocol switch injected via EXPO_PUBLIC_SIGO_DAEMON_PROTOCOL.
 * Defaults to `"orpc"` so production builds remain unchanged until cutover (ADR-0072, SIGO-823).
 */
export const daemonProtocol: DaemonProtocol =
  process.env.EXPO_PUBLIC_SIGO_DAEMON_PROTOCOL === "proto" ? "proto" : "orpc";

export const mobileAppVersion: string = appConfig.expo.version || "0.0.0";

export async function negotiateMobileDaemonHello(
  session: Session,
  signal: AbortSignal,
  hello: EnvironmentHello = environmentHello(mobileAppVersion),
): Promise<EnvironmentProtocol> {
  const { exchangeProtoEnvironmentHello } = await import("@sigo/environment/proto-hello");
  const { protocol } = await exchangeProtoEnvironmentHello(session, hello, signal);
  return protocol;
}
