import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { queryKeys } from "@sigo/state/react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryOptions,
} from "@tanstack/react-query";

import {
  approveMcpDrift,
  connectConnectorToken,
  disconnectConnector,
  inspectMcpServer,
  listConnectors,
  refreshMcpServer,
  removeMcpServer,
  saveMcpServer,
  setConnectionGrant,
  type ApproveMcpDriftRequest,
  type ConnectConnectorTokenRequest,
  type ListConnectorsResponse,
  type InspectMcpServerRequest,
  type SaveMcpServerRequest,
  type SetConnectionGrantRequest,
} from "../client.ts";
import { withGrant } from "./connection-list.ts";

function connectorsListKey(key: string) {
  return queryKeys.environment(key, "connectors", "list");
}

/** Reads the Connectors of a computer again. */
export function invalidateConnectors(queryClient: QueryClient, key: string): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: connectorsListKey(key) });
}

/** One list for all Bots of the computer: the catalog also says which other Bots use a connection. */
export function connectorsQueryOptions(
  key: string,
  rpc: DaemonRpcClient,
  enabled = true,
): UseQueryOptions<ListConnectorsResponse> {
  return {
    queryKey: connectorsListKey(key),
    enabled,
    queryFn: ({ signal }) => listConnectors(rpc, {}, signal),
  };
}

type Mutation<F extends (...args: never[]) => Promise<unknown>, Input> = UseMutationResult<
  Awaited<ReturnType<F>>,
  Error,
  Input
>;

/** The Connectors of a computer, for all of its Bots. */
export interface ComputerConnectors {
  readonly data: ListConnectorsResponse | undefined;
  readonly isLoading: boolean;
  /** Why the last read failed. */
  readonly error: Error | null;
  /** Reads the list again; resolves when the answer is there. */
  readonly refresh: () => Promise<unknown>;
  readonly connectToken: Mutation<typeof connectConnectorToken, ConnectConnectorTokenRequest>;
  readonly disconnect: Mutation<typeof disconnectConnector, string>;
  readonly inspectMcp: Mutation<typeof inspectMcpServer, InspectMcpServerRequest>;
  readonly saveMcp: Mutation<typeof saveMcpServer, SaveMcpServerRequest>;
  readonly refreshMcp: Mutation<typeof refreshMcpServer, string>;
  readonly approveDrift: Mutation<typeof approveMcpDrift, ApproveMcpDriftRequest>;
  readonly removeMcp: Mutation<typeof removeMcpServer, string>;
}

/** The same list with what one Bot may do. */
export interface BotConnectors extends ComputerConnectors {
  readonly setGrant: Mutation<typeof setConnectionGrant, Omit<SetConnectionGrantRequest, "botId">>;
}

function mutationPolicy(key: string) {
  return {
    mutationKey: queryKeys.environment(key, "connectors"),
    retry: false,
    networkMode: "always",
  } as const;
}

export function useComputerConnectors(
  key: string,
  rpc: DaemonRpcClient,
  enabled = true,
): ComputerConnectors {
  const queryClient = useQueryClient();
  const options = connectorsQueryOptions(key, rpc, enabled);
  const query = useQuery(options);
  const policy = mutationPolicy(key);
  const invalidate = () => invalidateConnectors(queryClient, key);

  const connectToken = useMutation({
    ...policy,
    mutationFn: (input: ConnectConnectorTokenRequest) => connectConnectorToken(rpc, input),
    onSuccess: invalidate,
  });

  const disconnect = useMutation({
    ...policy,
    mutationFn: (connectionId: string) => disconnectConnector(rpc, { connectionId }),
    // An answer that got lost may have ended the sign-in all the same.
    onSettled: invalidate,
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
    refresh: () => query.refetch(),
    connectToken,
    disconnect,
    inspectMcp,
    saveMcp,
    refreshMcp,
    approveDrift,
    removeMcp,
  };
}

export function useBotConnectors(
  key: string,
  rpc: DaemonRpcClient,
  botId: string,
  enabled = true,
): BotConnectors {
  const queryClient = useQueryClient();
  const connectors = useComputerConnectors(key, rpc, enabled);
  const setGrant = useMutation({
    ...mutationPolicy(key),
    mutationFn: (input: Omit<SetConnectionGrantRequest, "botId">) =>
      setConnectionGrant(rpc, { ...input, botId }),
    // The row answers at once; the read that follows says what the computer kept.
    async onMutate({ connectionId, level }) {
      await queryClient.cancelQueries({ queryKey: connectorsListKey(key) });
      const before = queryClient.getQueryData<ListConnectorsResponse>(connectorsListKey(key));
      if (before)
        queryClient.setQueryData(
          connectorsListKey(key),
          withGrant(before, botId, connectionId, level),
        );
      return before;
    },
    onError(_error, _input, before) {
      if (before) queryClient.setQueryData(connectorsListKey(key), before);
    },
    onSettled: () => invalidateConnectors(queryClient, key),
  });

  return { ...connectors, setGrant };
}
