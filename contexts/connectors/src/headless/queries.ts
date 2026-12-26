import type { DaemonRpcClient } from "@sigo/daemon-protocol";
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
  rpc: DaemonRpcClient,
  botId: string | undefined,
  enabled = true,
): UseQueryOptions<ListConnectorsResponse> {
  return {
    queryKey: connectorsListKey(key, botId),
    enabled,
    queryFn: ({ signal }) => listConnectors(rpc, { botId }, signal),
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
  /** Why the last read failed. */
  readonly error: Error | null;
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
  rpc: DaemonRpcClient,
  botId: string,
  enabled = true,
): BotConnectors {
  const queryClient = useQueryClient();
  const options = connectorsQueryOptions(key, rpc, botId, enabled);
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
    mutationFn: (input: StartConnectorOAuthRequest) => startConnectorOAuth(rpc, input),
  });

  const completeOAuth = useMutation({
    ...policy,
    mutationFn: (input: CompleteConnectorOAuthRequest) => completeConnectorOAuth(rpc, input),
    onSuccess: invalidate,
  });

  const connectToken = useMutation({
    ...policy,
    mutationFn: (input: ConnectConnectorTokenRequest) => connectConnectorToken(rpc, input),
    onSuccess: invalidate,
  });

  const disconnect = useMutation({
    ...policy,
    mutationFn: (connectionId: string) => disconnectConnector(rpc, { connectionId }),
    onSuccess: invalidate,
  });

  const setGrant = useMutation({
    ...policy,
    mutationFn: (input: Omit<SetConnectionGrantRequest, "botId">) =>
      setConnectionGrant(rpc, { ...input, botId }),
    async onSuccess() {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: connectorsListKey(key, botId), exact: true }),
        queryClient.invalidateQueries({ queryKey: connectorsListKey(key), exact: true }),
      ]);
    },
  });

  const inspectMcp = useMutation({
    ...policy,
    mutationFn: (input: InspectMcpServerRequest) => inspectMcpServer(rpc, input),
  });

  const saveMcp = useMutation({
    ...policy,
    mutationFn: (input: SaveMcpServerRequest) => saveMcpServer(rpc, input),
    onSuccess: invalidate,
  });

  const refreshMcp = useMutation({
    ...policy,
    mutationFn: (connectionId: string) => refreshMcpServer(rpc, { connectionId }),
    onSuccess: invalidate,
  });

  const approveDrift = useMutation({
    ...policy,
    mutationFn: (input: ApproveMcpDriftRequest) => approveMcpDrift(rpc, input),
    onSuccess: invalidate,
  });

  const removeMcp = useMutation({
    ...policy,
    mutationFn: (connectionId: string) => removeMcpServer(rpc, { connectionId }),
    onSuccess: invalidate,
  });

  return {
    data: query.data,
    isLoading: query.isLoading,
    error: query.error,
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
