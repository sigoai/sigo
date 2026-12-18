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
  checkConditions,
  claimProposalWebhookUrl,
  createRoutine,
  deleteRoutine,
  listRoutines,
  runRoutineNow,
  setBotRoutineMute,
  toggleRoutine,
  updateRoutine,
} from "../client.ts";
import type {
  ListRoutinesResponse,
  CreateRoutineRequest,
  DeleteRoutineRequest,
  ToggleRoutineRequest,
  UpdateRoutineRequest,
} from "../contract.ts";

export function routinesQueryOptions(
  key: string,
  rpc: DaemonRpcClient,
  botId: string,
  enabled = true,
): UseQueryOptions<ListRoutinesResponse> {
  return {
    queryKey: queryKeys.environment(key, "routines", "list", botId),
    queryFn: ({ signal }) => listRoutines(rpc, { botId }, signal),
    enabled,
  };
}

type Mutation<F extends (...args: never[]) => Promise<unknown>, Input> = UseMutationResult<
  Awaited<ReturnType<F>>,
  Error,
  Input
>;

export interface BotRoutines {
  readonly data: ListRoutinesResponse | undefined;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly create: Mutation<typeof createRoutine, Omit<CreateRoutineRequest, "botId">>;
  readonly update: Mutation<typeof updateRoutine, UpdateRoutineRequest>;
  readonly toggle: Mutation<typeof toggleRoutine, ToggleRoutineRequest>;
  readonly remove: Mutation<typeof deleteRoutine, DeleteRoutineRequest>;
  readonly runNow: Mutation<typeof runRoutineNow, string>;
  readonly checkNow: Mutation<typeof checkConditions, string | undefined>;
  readonly setMuted: Mutation<typeof setBotRoutineMute, boolean>;
  readonly claimProposalUrl: Mutation<typeof claimProposalWebhookUrl, string>;
  readonly invalidate: () => void;
}

export function useBotRoutines(
  key: string,
  rpc: DaemonRpcClient,
  botId: string,
  enabled = true,
): BotRoutines {
  const queryClient = useQueryClient();
  const options = routinesQueryOptions(key, rpc, botId, enabled);
  const query = useQuery(options);
  const queryKey = options.queryKey;
  const policy = {
    mutationKey: queryKeys.environment(key, "routines"),
    retry: false,
    networkMode: "always",
  } as const;
  const refresh = () => queryClient.invalidateQueries({ queryKey, exact: true });

  const create = useMutation({
    ...policy,
    mutationFn: (input: Omit<CreateRoutineRequest, "botId">) =>
      createRoutine(rpc, { ...input, botId }),
    onSuccess: refresh,
  });

  const update = useMutation({
    ...policy,
    mutationFn: (input: UpdateRoutineRequest) => updateRoutine(rpc, input),
    onSuccess: refresh,
  });

  const toggle = useMutation({
    ...policy,
    mutationFn: (input: ToggleRoutineRequest) => toggleRoutine(rpc, input),
    onSuccess: refresh,
  });

  const remove = useMutation({
    ...policy,
    mutationFn: (input: DeleteRoutineRequest) => deleteRoutine(rpc, input),
    onSuccess: refresh,
  });

  const runNow = useMutation({
    ...policy,
    mutationFn: (routineId: string) => runRoutineNow(rpc, { routineId }),
    onSuccess: refresh,
  });

  const checkNow = useMutation({
    ...policy,
    mutationFn: (routineId?: string) =>
      checkConditions(rpc, {
        botId,
        ...(routineId !== undefined && { routineId }),
        force: true,
      }),
    onSuccess: refresh,
  });

  const setMuted = useMutation({
    ...policy,
    mutationFn: (muted: boolean) => setBotRoutineMute(rpc, { botId, muted }),
    onSuccess: refresh,
  });

  const claimProposalUrl = useMutation({
    ...policy,
    mutationFn: (cardId: string) => claimProposalWebhookUrl(rpc, { cardId }),
    onSuccess: refresh,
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
    invalidate: () => void refresh(),
  };
}
