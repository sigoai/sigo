import { useBotSkills as useSharedSkills, skillDetailQueryOptions } from "@sigo/skills/headless";
import { useQuery } from "@tanstack/react-query";

import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";

/** Query + mutations for inspecting, forking, editing, importing/exporting, and cascade-revoking Skills for a Bot. */
export function useBotSkills(environmentId: string, botId: string, enabled = true) {
  const client = computerClient(useEnvironmentContext(), environmentId);
  return useSharedSkills(environmentKey(client.target), client.rpc, botId, enabled);
}

export function useSkillDetail(environmentId: string, botId: string, slugOrId: string | null) {
  const client = computerClient(useEnvironmentContext(), environmentId);
  return useQuery(
    skillDetailQueryOptions(environmentKey(client.target), client.rpc, botId, slugOrId),
  );
}
