import { queryKeys } from "@sigo/state/react";
import {
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryOptions,
} from "@tanstack/react-query";

import {
  deleteSkill,
  executeSkillRevocation,
  exportSkill,
  forkOfficialSkill,
  getSkill,
  importSkill,
  listSkills,
  previewSkillRevocation,
  saveSkill,
  toggleSkill,
  type DeleteSkillRequest,
  type ExecuteRevocationRequest,
  type ExportSkillRequest,
  type ForkOfficialSkillRequest,
  type ImportSkillRequest,
  type PreviewRevocationRequest,
  type SaveSkillRequest,
  type SkillApiTransport,
  type ListSkillsResponse,
  type GetSkillResponse,
  type ToggleSkillRequest,
} from "../client.ts";

export function skillsListQueryOptions(
  key: string,
  transport: SkillApiTransport,
  botId: string,
  enabled = true,
): UseQueryOptions<ListSkillsResponse> {
  return {
    queryKey: queryKeys.environment(key, "skills", "list", botId),
    queryFn: ({ signal }) => listSkills(transport, { botId }, signal),
    enabled,
    staleTime: 10_000,
  };
}

export function skillDetailQueryOptions(
  key: string,
  transport: SkillApiTransport,
  botId: string,
  slugOrId: string | null,
): UseQueryOptions<GetSkillResponse> {
  return {
    queryKey: queryKeys.environment(key, "skills", "detail", botId, slugOrId),
    queryFn:
      slugOrId === null
        ? skipToken
        : ({ signal }) => getSkill(transport, { slugOrId, botId }, signal),
  };
}

type Mutation<F extends (...args: never[]) => Promise<unknown>, Input> = UseMutationResult<
  Awaited<ReturnType<F>>,
  Error,
  Input
>;

export interface BotSkills {
  readonly skills: ListSkillsResponse["skills"];
  readonly catalog: ListSkillsResponse["catalog"] | undefined;
  readonly isLoading: boolean;
  readonly saveSkill: Mutation<typeof saveSkill, SaveSkillRequest>;
  readonly forkOfficial: Mutation<
    typeof forkOfficialSkill,
    Omit<ForkOfficialSkillRequest, "botId">
  >;
  readonly toggleSkill: Mutation<typeof toggleSkill, Omit<ToggleSkillRequest, "botId">>;
  readonly deleteSkill: Mutation<typeof deleteSkill, DeleteSkillRequest>;
  readonly importSkill: Mutation<typeof importSkill, Omit<ImportSkillRequest, "botId">>;
  readonly exportSkill: Mutation<typeof exportSkill, ExportSkillRequest>;
  readonly previewRevocation: Mutation<typeof previewSkillRevocation, PreviewRevocationRequest>;
  readonly executeRevocation: Mutation<typeof executeSkillRevocation, ExecuteRevocationRequest>;
}

export function useBotSkills(
  key: string,
  transport: SkillApiTransport,
  botId: string,
  enabled = true,
): BotSkills {
  const queryClient = useQueryClient();
  const options = skillsListQueryOptions(key, transport, botId, enabled);
  const query = useQuery(options);
  const policy = {
    mutationKey: queryKeys.environment(key, "skills"),
    retry: false,
    networkMode: "always",
  } as const;
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.environment(key, "skills") });

  const saveMutation = useMutation({
    ...policy,
    mutationFn: (request: SaveSkillRequest) => saveSkill(transport, { ...request, botId }),
    onSuccess: invalidate,
  });

  const forkMutation = useMutation({
    ...policy,
    mutationFn: (request: Omit<ForkOfficialSkillRequest, "botId">) =>
      forkOfficialSkill(transport, { ...request, botId }),
    onSuccess: invalidate,
  });

  const toggleMutation = useMutation({
    ...policy,
    mutationFn: (request: Omit<ToggleSkillRequest, "botId">) =>
      toggleSkill(transport, { ...request, botId }),
    async onSuccess() {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: options.queryKey, exact: true }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.environment(key, "skills", "detail", botId),
        }),
      ]);
    },
  });

  const deleteMutation = useMutation({
    ...policy,
    mutationFn: (request: DeleteSkillRequest) => deleteSkill(transport, request),
    onSuccess: invalidate,
  });

  const importMutation = useMutation({
    ...policy,
    mutationFn: (request: Omit<ImportSkillRequest, "botId">) =>
      importSkill(transport, { ...request, botId }),
    onSuccess: invalidate,
  });

  const exportMutation = useMutation({
    ...policy,
    mutationFn: (request: ExportSkillRequest) => exportSkill(transport, request),
  });

  const previewRevocationMutation = useMutation({
    ...policy,
    mutationFn: (request: PreviewRevocationRequest) => previewSkillRevocation(transport, request),
  });

  const executeRevocationMutation = useMutation({
    ...policy,
    mutationFn: (request: ExecuteRevocationRequest) => executeSkillRevocation(transport, request),
    onSuccess: invalidate,
  });

  return {
    skills: query.data?.skills ?? [],
    catalog: query.data?.catalog,
    isLoading: query.isPending,
    saveSkill: saveMutation,
    forkOfficial: forkMutation,
    toggleSkill: toggleMutation,
    deleteSkill: deleteMutation,
    importSkill: importMutation,
    exportSkill: exportMutation,
    previewRevocation: previewRevocationMutation,
    executeRevocation: executeRevocationMutation,
  };
}
