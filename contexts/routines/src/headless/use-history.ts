import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { queryKeys } from "@sigo/state/react";
import { useQueries, useQuery, useQueryClient, queryOptions } from "@tanstack/react-query";

import { getRoutine } from "../client.ts";
import type { RoutineHit, GetRoutineResponse, RoutineSummary } from "../contract.ts";

interface RoutineTarget {
  readonly environmentKey: string;
  readonly rpc: DaemonRpcClient;
}
function historyOptions(client: RoutineTarget, botId: string, routineId: string, online: boolean) {
  const queryKey = queryKeys.environment(
    client.environmentKey,
    "routines",
    "detail",
    botId,
    routineId,
  );
  return queryOptions({
    queryKey,
    queryFn: async ({ signal }) => {
      const result = await getRoutine(client.rpc, { routineId }, signal);
      if (
        result.routine.id !== routineId ||
        result.routine.botId !== botId ||
        result.hits.some((hit) => hit.botId !== botId || hit.routineId !== routineId)
      )
        throw new Error("Unable to read this Routine.");
      return result;
    },
    enabled: online,
    refetchInterval: (query) =>
      query.state.data?.hits.some((h) => h.state.kind === "working" || h.state.kind === "waiting")
        ? 2000
        : 15000,
  });
}
export function useRoutineConversations(
  client: RoutineTarget,
  botId: string,
  online: boolean,
  routines: readonly RoutineSummary[] | undefined,
): {
  readonly pending: boolean;
  readonly retry: () => void;
  readonly conversations: readonly { readonly name: string; readonly hit: RoutineHit }[];
} {
  const histories = useQueries({
    queries: (routines ?? []).map((routine) => historyOptions(client, botId, routine.id, online)),
  });
  return {
    retry: () => {
      for (const history of histories) void history.refetch();
    },
    pending: histories.some((query) => query.isPending),
    conversations: histories.flatMap(({ data }) =>
      data ? data.hits.map((hit) => ({ name: data.routine.name, hit })) : [],
    ),
  };
}

export function useRoutineHistory(
  client: RoutineTarget,
  botId: string,
  routineId: string,
  online: boolean,
): {
  readonly data: GetRoutineResponse | undefined;
  readonly isError: boolean;
  readonly isPending: boolean;
  readonly refresh: (hit?: RoutineHit) => void;
} {
  const cache = useQueryClient();
  const options = historyOptions(client, botId, routineId, online);
  const { queryKey } = options;
  const query = useQuery(options);
  function refresh(hit?: RoutineHit) {
    if (hit && hit.botId === botId && hit.routineId === routineId) {
      cache.setQueryData<GetRoutineResponse>(queryKey, (current) =>
        current && !current.hits.some((h) => h.id === hit.id)
          ? { ...current, hits: [hit, ...current.hits] }
          : current,
      );
    }
    void query.refetch();
  }
  return { data: query.data, isError: query.isError, isPending: query.isPending, refresh };
}
