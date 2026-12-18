import { useBotRoutines as useSharedRoutines } from "@sigo/routines/headless";

import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

/** Query and mutations for a Bot's standing Routines (`Triggers and automations`). */
export function useBotRoutines(environmentId: string, botId: string, enabled = true) {
  const client = computerClient(useWorkbench(), environmentId);
  return useSharedRoutines(environmentKey(client.target), client.rpc, botId, enabled);
}
