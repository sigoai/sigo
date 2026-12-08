import {
  checkConditions,
  claimProposalWebhookUrl,
  createRoutine,
  deleteRoutine,
  listRoutines,
  runRoutineNow,
  setBotRoutineMute,
  toggleRoutine,
  updateRoutine,
  type RoutineApiTransport,
} from "@sigo/routines/client";
import type {
  CreateRoutineRequest,
  DeleteRoutineRequest,
  ToggleRoutineRequest,
  UpdateRoutineRequest,
} from "@sigo/routines/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  computerClient,
  environmentKey,
  workbenchProof,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

export function routinesQueryKey(client: EnvironmentClient, botId: string) {
  return ["routines", "list", environmentKey(client.target), botId] as const;
}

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
  const workbench = useWorkbench();
  const queryClient = useQueryClient();
  const client = computerClient(workbench, environmentId);
  const transport = createWebRoutineTransport(client);
  const queryKey = routinesQueryKey(client, botId);

  const query = useQuery({
    queryKey,
    enabled,
    queryFn: ({ signal }) => listRoutines(transport, { botId }, signal),
  });

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey });
  }

  const create = useMutation({
    mutationFn: (input: Omit<CreateRoutineRequest, "botId">) =>
      createRoutine(transport, { ...input, botId }),
    onSuccess: invalidate,
  });

  const update = useMutation({
    mutationFn: (input: UpdateRoutineRequest) => updateRoutine(transport, input),
    onSuccess: invalidate,
  });

  const toggle = useMutation({
    mutationFn: (input: ToggleRoutineRequest) => toggleRoutine(transport, input),
    onSuccess: invalidate,
  });

  const remove = useMutation({
    mutationFn: (input: DeleteRoutineRequest) => deleteRoutine(transport, input),
    onSuccess: invalidate,
  });

  const runNow = useMutation({
    mutationFn: (routineId: string) => runRoutineNow(transport, { routineId }),
    onSuccess: invalidate,
  });

  const checkNow = useMutation({
    mutationFn: (routineId?: string) =>
      checkConditions(transport, {
        botId,
        ...(routineId !== undefined && { routineId }),
        force: true,
      }),
    onSuccess: invalidate,
  });

  const setMuted = useMutation({
    mutationFn: (muted: boolean) => setBotRoutineMute(transport, { botId, muted }),
    onSuccess: invalidate,
  });

  const claimProposalUrl = useMutation({
    mutationFn: (cardId: string) => claimProposalWebhookUrl(transport, { cardId }),
    onSuccess: invalidate,
  });

  return {
    data: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    create,
    update,
    toggle,
    remove,
    runNow,
    checkNow,
    setMuted,
    claimProposalUrl,
    invalidate,
  };
}
