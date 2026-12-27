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
  addMcpServer,
  approveMcpDrift,
  connectConnectorToken,
  disconnectConnector,
  listConnectors,
  refreshMcpServer,
  type AddMcpServerRequest,
  type ApproveMcpDriftRequest,
  type ConnectConnectorTokenRequest,
  type ListConnectorsResponse,
  type SetConnectionGrantRequest,
} from "../client.ts";
import { openGrantChange } from "./grant-changes.ts";
import { saveGrant } from "./lost-replies.ts";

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

export interface BotConnectors {
  readonly data: ListConnectorsResponse | undefined;
  readonly isLoading: boolean;
  /** Why the last read failed. */
  readonly error: Error | null;
  /** Reads the list again; resolves when the answer is there. */
  readonly refresh: () => Promise<unknown>;
  readonly connectToken: Mutation<typeof connectConnectorToken, ConnectConnectorTokenRequest>;
  readonly disconnect: Mutation<typeof disconnectConnector, string>;
  /** Fails with `ChangeUnconfirmed` when nobody knows whether the computer kept it. */
  readonly setGrant: Mutation<typeof saveGrant, Omit<SetConnectionGrantRequest, "botId">>;
  readonly addMcp: Mutation<typeof addMcpServer, Omit<AddMcpServerRequest, "botId">>;
  readonly refreshMcp: Mutation<typeof refreshMcpServer, string>;
  readonly approveDrift: Mutation<typeof approveMcpDrift, ApproveMcpDriftRequest>;
}

export function useBotConnectors(
  key: string,
  rpc: DaemonRpcClient,
  /** Absent in Settings, where no Bot gets anything. */
  botId: string | undefined,
  enabled = true,
): BotConnectors {
  const queryClient = useQueryClient();
  const options = connectorsQueryOptions(key, rpc, enabled);
  const query = useQuery(options);
  const policy = {
    mutationKey: queryKeys.environment(key, "connectors"),
    retry: false,
    networkMode: "always",
  } as const;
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

  const setGrant = useMutation({
    ...policy,
    mutationFn(input: Omit<SetConnectionGrantRequest, "botId">) {
      if (botId === undefined) throw new Error("A grant belongs to a Bot.");
      return saveGrant(rpc, { ...input, botId });
    },
    // The row answers at once; the read that follows says what the computer kept.
    async onMutate({ connectionId, level }) {
      await queryClient.cancelQueries({ queryKey: connectorsListKey(key) });
      if (botId === undefined) return undefined;
      return openGrantChange(queryClient, connectorsListKey(key), { botId, connectionId, level });
    },
    onSettled(_answer, error, _input, close) {
      // While another change is open, a read would put its row back.
      return !close || close(error === null) ? invalidate() : undefined;
    },
  });

  const addMcp = useMutation({
    ...policy,
    mutationFn: (input: Omit<AddMcpServerRequest, "botId">) =>
      addMcpServer(rpc, { ...input, ...(botId !== undefined && { botId }) }),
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

  return {
    data: query.data,
    isLoading: query.isLoading,
    error: query.error,
    refresh: () => query.refetch(),
    connectToken,
    disconnect,
    setGrant,
    addMcp,
    refreshMcp,
    approveDrift,
  };
}
