import {
  environmentHello,
  type EnvironmentHello,
  type EnvironmentProtocol,
} from "@sigo/environment/contract";
import type { Session } from "@sigo/secure-channel";

import appConfig from "../../app.json";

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
