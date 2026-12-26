import {
  useBotConnectors as useSharedBotConnectors,
  useComputerConnectors as useSharedComputerConnectors,
  type BotConnectors,
  type ComputerConnectors,
} from "@sigo/connectors/headless";
import type { DaemonRpcClient } from "@sigo/daemon-protocol";

import {
  computerClient,
  environmentKey,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import {
  useEnvironmentContext,
  type EnvironmentSession,
} from "../environment/environment-context.ts";

/** How the sign-in to a connector reaches one computer. */
interface ConnectorsReach {
  readonly environmentId: string;
  readonly rpc: DaemonRpcClient;
  /** Desktop, where a sign-in page opens in the system browser. */
  readonly host: boolean;
  /** Service that this computer is reached through. */
  readonly service: string | undefined;
}

export interface ConnectorsApi extends ComputerConnectors, ConnectorsReach {}
export interface BotConnectorsApi extends BotConnectors, ConnectorsReach {}

function reachOf(session: EnvironmentSession, client: EnvironmentClient): ConnectorsReach {
  return {
    environmentId: client.target.environmentId,
    rpc: client.rpc,
    host: session.host,
    service: session.service?.origin,
  };
}

/**
 * The Connectors of a computer with their changes. While `enabled` is false only what was read
 * before is there.
 */
export function useComputerConnectors(environmentId: string, enabled = true): ConnectorsApi {
  const session = useEnvironmentContext();
  const client = computerClient(session, environmentId);
  const connectors = useSharedComputerConnectors(
    environmentKey(client.target),
    client.rpc,
    enabled,
  );
  return { ...connectors, ...reachOf(session, client) };
}

/** The same for one Bot: `setGrant` changes what `botId` may do. */
export function useBotConnectors(
  environmentId: string,
  botId: string,
  enabled = true,
): BotConnectorsApi {
  const session = useEnvironmentContext();
  const client = computerClient(session, environmentId);
  const connectors = useSharedBotConnectors(
    environmentKey(client.target),
    client.rpc,
    botId,
    enabled,
  );
  return { ...connectors, ...reachOf(session, client) };
}
