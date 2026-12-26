import {
  addServerErrorText,
  connectorErrorText,
  invalidateConnectors,
  useBotConnectors as useSharedConnectors,
  type BotServiceRow,
} from "@sigo/connectors/headless";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { toast } from "../../ui/index.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { addServerOrSignIn, beginConnectorSignIn } from "./connector-sign-in.ts";

/** Query and mutations for environment Connections, per-Bot grants, and owner-added remote MCP servers. */
export function useBotConnectors(environmentId: string, botId: string) {
  const session = useEnvironmentContext();
  const queryClient = useQueryClient();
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
  /** Adds a server by its address, through its own sign-in page when it has one. */
  const addServer = useMutation({
    mutationFn: ({ serverUrl, token }: { readonly serverUrl: string; readonly token: string }) =>
      token
        ? connectors.addMcp.mutateAsync({ serverUrl, signIn: { method: "token", token } })
        : addServerOrSignIn(
            client.rpc,
            {
              service: session.service?.origin,
              environmentId,
              botId,
              name: serverUrl,
              serverUrl,
            },
            session.host,
          ),
    retry: false,
    networkMode: "always",
    onSuccess: () => invalidateConnectors(queryClient, environmentKey(client.target)),
    onError: (error) => toast.error(addServerErrorText(error)),
  });
  return { ...connectors, signIn, addServer };
}
