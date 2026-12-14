import {
  RELAY_PROTOCOL_V2,
  isAccountToken,
  relaySocketUrl,
  relayV2EnvironmentPath,
} from "./contract.ts";
import { createRelayDataCarrier, type RelayDataCarrier } from "./data-carrier.ts";

export function openRelayCarrier(
  origin: URL,
  environmentId: string,
  credential: string,
  signal: AbortSignal,
  openSocket: (url: URL, protocols: string[]) => WebSocket = (url, protocols) =>
    new WebSocket(url, protocols),
): RelayDataCarrier {
  signal.throwIfAborted();
  if (!isAccountToken(credential)) throw new Error("Invalid account token.");
  const url = relaySocketUrl(origin, `${relayV2EnvironmentPath(environmentId)}/client`);
  return createRelayDataCarrier(openSocket(url, [RELAY_PROTOCOL_V2, credential]), signal);
}
