import { getRoutine } from "@sigo/routines/client";
import type { RoutineHit, GetRoutineResponse, RoutineSummary } from "@sigo/routines/contract";
import { useBotRoutines as useSharedRoutines } from "@sigo/routines/headless";
import { queryKeys } from "@sigo/state/react";
import { useQueries, useQuery, useQueryClient, queryOptions } from "@tanstack/react-query";

import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";

/** Query and mutations for a Bot's standing Routines (`Triggers and automations`). */
export function useBotRoutines(environmentId: string, botId: string, enabled = true) {
  const client = computerClient(useEnvironmentContext(), environmentId);
  return useSharedRoutines(environmentKey(client.target), client.rpc, botId, enabled);
}

function historyOptions(
  client: ReturnType<typeof computerClient>,
  botId: string,
  routineId: string,
  online: boolean,
) {
  const queryKey = queryKeys.environment(
    environmentKey(client.target),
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
  environmentId: string,
  botId: string,
  online: boolean,
  routines: readonly RoutineSummary[] | undefined,
) {
  const client = computerClient(useEnvironmentContext(), environmentId);
  const histories = useQueries({
    queries: (routines ?? []).map((routine) => historyOptions(client, botId, routine.id, online)),
  });
  return {
    pending: histories.some((query) => query.isPending),
    conversations: histories.flatMap(({ data }) =>
      data ? data.hits.map((hit) => ({ name: data.routine.name, hit })) : [],
    ),
  };
}

export function useRoutineHistory(
  environmentId: string,
  botId: string,
  routineId: string,
  online: boolean,
) {
  const client = computerClient(useEnvironmentContext(), environmentId);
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
