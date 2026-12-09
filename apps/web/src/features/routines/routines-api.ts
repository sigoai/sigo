import type { RoutineApiTransport } from "@sigo/routines/client";
import { useBotRoutines as useSharedRoutines } from "@sigo/routines/headless";

import {
  computerClient,
  environmentKey,
  workbenchProof,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

/** Build a `RoutineApiTransport` over an `EnvironmentClient` (local owner or trusted device via Relay). */
export function createWebRoutineTransport(client: EnvironmentClient): RoutineApiTransport {
  return {
    async postJson(path, body, signal) {
      const { proof, lease } = await workbenchProof(client, "bots", signal, { join: true });
      const payload = body !== null && typeof body === "object" ? body : {};
      return lease.api
        .post(path, {
          json: { ...proof, ...payload },
          ...(signal && { signal }),
        })
        .json();
    },
  };
}

/** Query and mutations for a Bot's standing Routines (`Triggers and automations`). */
export function useBotRoutines(environmentId: string, botId: string, enabled = true) {
  const client = computerClient(useWorkbench(), environmentId);
  return useSharedRoutines(
    environmentKey(client.target),
    createWebRoutineTransport(client),
    botId,
    enabled,
  );
}
