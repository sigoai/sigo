import {
  connectorErrorText,
  useBotConnectors as useSharedConnectors,
  type BotServiceRow,
} from "@sigo/connectors/headless";
import { useMutation } from "@tanstack/react-query";

import { toast } from "../../ui/index.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { beginConnectorSignIn } from "./connector-sign-in.ts";

/** Query and mutations for environment Connections, per-Bot grants, and owner-added remote MCP servers. */
export function useBotConnectors(environmentId: string, botId: string) {
  const session = useEnvironmentContext();
  const client = computerClient(session, environmentId);
  const connectors = useSharedConnectors(environmentKey(client.target), client.rpc, botId);
  /** Leaves for the sign-in page of a service. A connection that is signed in again keeps its grants. */
  const signIn = useMutation({
    mutationFn: ({ connectorId, name, connection }: BotServiceRow) =>
      beginConnectorSignIn(
        client.rpc,
        {
          service: session.service?.origin,
          environmentId,
          botId,
          connectorId,
          name,
          reconnectConnectionId: connection?.id,
        },
        session.host,
      ),
    retry: false,
    networkMode: "always",
    onError(error) {
      toast.error(connectorErrorText(error, "Could not start the sign-in. Try again."));
    },
  });
  return { ...connectors, signIn };
}
