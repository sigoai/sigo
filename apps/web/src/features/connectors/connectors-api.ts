import {
  useBotConnectors as useSharedConnectors,
  type BotConnectors,
} from "@sigo/connectors/headless";
import type { DaemonRpcClient } from "@sigo/daemon-protocol";

import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";

export interface ConnectorsApi extends BotConnectors {
  readonly environmentId: string;
  readonly rpc: DaemonRpcClient;
  /** Desktop, where a sign-in page opens in the system browser. */
  readonly host: boolean;
  /** Service that this computer is reached through. */
  readonly service: string | undefined;
}

/**
 * The Connectors of a computer with their changes. `setGrant` changes what `botId` may do. While
 * `enabled` is false only what was read before is there.
 */
export function useBotConnectors(
  environmentId: string,
  botId: string | undefined,
  enabled = true,
): ConnectorsApi {
  const session = useEnvironmentContext();
  const client = computerClient(session, environmentId);
  const connectors = useSharedConnectors(environmentKey(client.target), client.rpc, botId, enabled);
  return {
    ...connectors,
    environmentId,
    rpc: client.rpc,
    host: session.host,
    service: session.service?.origin,
  };
}
