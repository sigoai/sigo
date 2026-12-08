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
  type ToggleSkillRequest,
} from "@sigo/skills/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  computerClient,
  environmentKey,
  workbenchProof,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

export function skillsListQueryKey(client: EnvironmentClient, botId?: string) {
  return ["skills", "list", environmentKey(client.target), botId ?? "all"] as const;
}

export function skillDetailQueryKey(
  client: EnvironmentClient,
  botId: string | undefined,
  slugOrId: string,
) {
  return ["skills", "detail", environmentKey(client.target), botId ?? "all", slugOrId] as const;
}

/** Build a `SkillApiTransport` over an `EnvironmentClient` (proof-free for local owner, `bots` proof via Relay). */
export function createWebSkillTransport(client: EnvironmentClient): SkillApiTransport {
  return {
    async postJson(path, body, signal) {
      const { proof, lease } = await workbenchProof(client, "bots", signal, { join: true });
      return lease.api
        .post(path, {
          json: { ...proof, ...body },
          ...(signal && { signal }),
        })
        .json();
    },
  };
}

/** Query + mutations for inspecting, forking, editing, importing/exporting, and cascade-revoking Skills for a Bot. */
export function useBotSkills(environmentId: string, botId: string, enabled = true) {
  const workbench = useWorkbench();
  const queryClient = useQueryClient();
  const client = computerClient(workbench, environmentId);
  const transport = createWebSkillTransport(client);
  const listKey = skillsListQueryKey(client, botId);

  const query = useQuery({
    queryKey: listKey,
    enabled,
    queryFn: ({ signal }) => listSkills(transport, { botId }, signal),
    staleTime: 10_000,
    retry: false,
  });

  function invalidateAll() {
    void queryClient.invalidateQueries({ queryKey: ["skills"] });
  }

  const saveMutation = useMutation({
    mutationFn: (request: SaveSkillRequest) => saveSkill(transport, { ...request, botId }),
    onSuccess: invalidateAll,
  });

  const forkMutation = useMutation({
    mutationFn: (request: Omit<ForkOfficialSkillRequest, "botId">) =>
      forkOfficialSkill(transport, { ...request, botId }),
    onSuccess: invalidateAll,
  });

  const toggleMutation = useMutation({
    mutationFn: (request: Omit<ToggleSkillRequest, "botId">) =>
      toggleSkill(transport, { ...request, botId }),
    onSuccess: invalidateAll,
  });

  const deleteMutation = useMutation({
    mutationFn: (request: DeleteSkillRequest) => deleteSkill(transport, request),
    onSuccess: invalidateAll,
  });

  const importMutation = useMutation({
    mutationFn: (request: Omit<ImportSkillRequest, "botId">) =>
      importSkill(transport, { ...request, botId }),
    onSuccess: invalidateAll,
  });

  const exportMutation = useMutation({
    mutationFn: (request: ExportSkillRequest) => exportSkill(transport, request),
  });

  const previewRevocationMutation = useMutation({
    mutationFn: (request: PreviewRevocationRequest) => previewSkillRevocation(transport, request),
  });

  const executeRevocationMutation = useMutation({
    mutationFn: (request: ExecuteRevocationRequest) => executeSkillRevocation(transport, request),
    onSuccess: invalidateAll,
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

/** Load full inspectable `SkillDetail` (SKILL.md, reference files, immutable versions & lineage). */
export function useSkillDetail(environmentId: string, botId: string, slugOrId: string | null) {
  const workbench = useWorkbench();
  const client = computerClient(workbench, environmentId);
  const transport = createWebSkillTransport(client);

  return useQuery({
    queryKey: skillDetailQueryKey(client, botId, slugOrId ?? ""),
    queryFn: ({ signal }) => getSkill(transport, { slugOrId: slugOrId!, botId }, signal),
    enabled: slugOrId !== null,
    retry: false,
  });
}
