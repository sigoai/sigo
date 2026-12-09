import { queryKeys } from "@sigo/state/react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryOptions,
} from "@tanstack/react-query";

import {
  approveMcpDrift,
  completeConnectorOAuth,
  connectConnectorToken,
  disconnectConnector,
  inspectMcpServer,
  listConnectors,
  refreshMcpServer,
  removeMcpServer,
  saveMcpServer,
  setConnectionGrant,
  startConnectorOAuth,
  type ApproveMcpDriftRequest,
  type CompleteConnectorOAuthRequest,
  type ConnectConnectorTokenRequest,
  type ConnectorApiTransport,
  type ListConnectorsResponse,
  type InspectMcpServerRequest,
  type SaveMcpServerRequest,
  type SetConnectionGrantRequest,
  type StartConnectorOAuthRequest,
} from "../client.ts";

function connectorsListKey(key: string, botId?: string) {
  return queryKeys.environment(key, "connectors", "list", botId ?? null);
}

export function connectorsQueryOptions(
  key: string,
  transport: ConnectorApiTransport,
  botId: string | undefined,
  enabled = true,
): UseQueryOptions<ListConnectorsResponse> {
  return {
    queryKey: connectorsListKey(key, botId),
    enabled,
    queryFn: ({ signal }) => listConnectors(transport, { botId }, signal),
  };
}

type Mutation<F extends (...args: never[]) => Promise<unknown>, Input> = UseMutationResult<
  Awaited<ReturnType<F>>,
  Error,
  Input
>;

export interface BotConnectors {
  readonly data: ListConnectorsResponse | undefined;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly startOAuth: Mutation<typeof startConnectorOAuth, StartConnectorOAuthRequest>;
  readonly completeOAuth: Mutation<typeof completeConnectorOAuth, CompleteConnectorOAuthRequest>;
  readonly connectToken: Mutation<typeof connectConnectorToken, ConnectConnectorTokenRequest>;
  readonly disconnect: Mutation<typeof disconnectConnector, string>;
  readonly setGrant: Mutation<typeof setConnectionGrant, Omit<SetConnectionGrantRequest, "botId">>;
  readonly inspectMcp: Mutation<typeof inspectMcpServer, InspectMcpServerRequest>;
  readonly saveMcp: Mutation<typeof saveMcpServer, SaveMcpServerRequest>;
  readonly refreshMcp: Mutation<typeof refreshMcpServer, string>;
  readonly approveDrift: Mutation<typeof approveMcpDrift, ApproveMcpDriftRequest>;
  readonly removeMcp: Mutation<typeof removeMcpServer, string>;
}

export function useBotConnectors(
  key: string,
  transport: ConnectorApiTransport,
  botId: string,
  enabled = true,
): BotConnectors {
  const queryClient = useQueryClient();
  const options = connectorsQueryOptions(key, transport, botId, enabled);
  const query = useQuery(options);
  const policy = {
    mutationKey: queryKeys.environment(key, "connectors"),
    retry: false,
    networkMode: "always",
  } as const;
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.environment(key, "connectors", "list") });

  const startOAuth = useMutation({
    ...policy,
    mutationFn: (input: StartConnectorOAuthRequest) => startConnectorOAuth(transport, input),
  });

  const completeOAuth = useMutation({
    ...policy,
    mutationFn: (input: CompleteConnectorOAuthRequest) => completeConnectorOAuth(transport, input),
    onSuccess: invalidate,
  });

  const connectToken = useMutation({
    ...policy,
    mutationFn: (input: ConnectConnectorTokenRequest) => connectConnectorToken(transport, input),
    onSuccess: invalidate,
  });

  const disconnect = useMutation({
    ...policy,
    mutationFn: (connectionId: string) => disconnectConnector(transport, { connectionId }),
    onSuccess: invalidate,
  });

  const setGrant = useMutation({
    ...policy,
    mutationFn: (input: Omit<SetConnectionGrantRequest, "botId">) =>
      setConnectionGrant(transport, { ...input, botId }),
    async onSuccess() {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: connectorsListKey(key, botId), exact: true }),
        queryClient.invalidateQueries({ queryKey: connectorsListKey(key), exact: true }),
      ]);
    },
  });

  const inspectMcp = useMutation({
    ...policy,
    mutationFn: (input: InspectMcpServerRequest) => inspectMcpServer(transport, input),
  });

  const saveMcp = useMutation({
    ...policy,
    mutationFn: (input: SaveMcpServerRequest) => saveMcpServer(transport, input),
    onSuccess: invalidate,
  });

  const refreshMcp = useMutation({
    ...policy,
    mutationFn: (connectionId: string) => refreshMcpServer(transport, { connectionId }),
    onSuccess: invalidate,
  });

  const approveDrift = useMutation({
    ...policy,
    mutationFn: (input: ApproveMcpDriftRequest) => approveMcpDrift(transport, input),
    onSuccess: invalidate,
  });

  const removeMcp = useMutation({
    ...policy,
    mutationFn: (connectionId: string) => removeMcpServer(transport, { connectionId }),
    onSuccess: invalidate,
  });

  return {
    data: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    startOAuth,
    completeOAuth,
    connectToken,
    disconnect,
    setGrant,
    inspectMcp,
    saveMcp,
    refreshMcp,
    approveDrift,
    removeMcp,
  };
}
