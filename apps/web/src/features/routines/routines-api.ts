import type { RoutineSummary } from "@sigo/routines/contract";
import {
  useBotRoutines as useSharedRoutines,
  useRoutineHistory as useHistory,
  useRoutineConversations as useConversations,
} from "@sigo/routines/headless";

import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";

/** Query and mutations for a Bot's standing Routines (`Triggers and automations`). */
export function useBotRoutines(environmentId: string, botId: string, enabled = true) {
  const client = computerClient(useEnvironmentContext(), environmentId);
  return useSharedRoutines(environmentKey(client.target), client.rpc, botId, enabled);
}

function useTarget(environmentId: string) {
  const client = computerClient(useEnvironmentContext(), environmentId);
  return { environmentKey: environmentKey(client.target), rpc: client.rpc };
}
export function useRoutineConversations(
  environmentId: string,
  botId: string,
  online: boolean,
  routines: readonly RoutineSummary[] | undefined,
) {
  return useConversations(useTarget(environmentId), botId, online, routines);
}
export function useRoutineHistory(
  environmentId: string,
  botId: string,
  routineId: string,
  online: boolean,
) {
  return useHistory(useTarget(environmentId), botId, routineId, online);
}
