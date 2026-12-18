import { useBotRoutines as useSharedRoutines } from "@sigo/routines/headless";

import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";

/** Query and mutations for a Bot's standing Routines (`Triggers and automations`). */
export function useBotRoutines(environmentId: string, botId: string, enabled = true) {
  const client = computerClient(useEnvironmentContext(), environmentId);
  return useSharedRoutines(environmentKey(client.target), client.rpc, botId, enabled);
}
