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
  type RoutineApiTransport,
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
  transport: RoutineApiTransport,
  botId: string,
  enabled = true,
): UseQueryOptions<ListRoutinesResponse> {
  return {
    queryKey: queryKeys.environment(key, "routines", "list", botId),
    queryFn: ({ signal }) => listRoutines(transport, { botId }, signal),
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
  readonly invalidate: () => Promise<void>;
}

export function useBotRoutines(
  key: string,
  transport: RoutineApiTransport,
  botId: string,
  enabled = true,
): BotRoutines {
  const queryClient = useQueryClient();
  const options = routinesQueryOptions(key, transport, botId, enabled);
  const query = useQuery(options);
  const queryKey = options.queryKey;
  const policy = {
    mutationKey: queryKeys.environment(key, "routines"),
    retry: false,
    networkMode: "always",
  } as const;
  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKey });

  const create = useMutation({
    ...policy,
    mutationFn: (input: Omit<CreateRoutineRequest, "botId">) =>
      createRoutine(transport, { ...input, botId }),
    onSuccess: invalidate,
  });

  const update = useMutation({
    ...policy,
    mutationFn: (input: UpdateRoutineRequest) => updateRoutine(transport, input),
    onSuccess: invalidate,
  });

  const toggle = useMutation({
    ...policy,
    mutationFn: (input: ToggleRoutineRequest) => toggleRoutine(transport, input),
    onSuccess: invalidate,
  });

  const remove = useMutation({
    ...policy,
    mutationFn: (input: DeleteRoutineRequest) => deleteRoutine(transport, input),
    onSuccess: invalidate,
  });

  const runNow = useMutation({
    ...policy,
    mutationFn: (routineId: string) => runRoutineNow(transport, { routineId }),
    onSuccess: invalidate,
  });

  const checkNow = useMutation({
    ...policy,
    mutationFn: (routineId?: string) =>
      checkConditions(transport, {
        botId,
        ...(routineId !== undefined && { routineId }),
        force: true,
      }),
    onSuccess: invalidate,
  });

  const setMuted = useMutation({
    ...policy,
    mutationFn: (muted: boolean) => setBotRoutineMute(transport, { botId, muted }),
    onSuccess: invalidate,
  });

  const claimProposalUrl = useMutation({
    ...policy,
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
