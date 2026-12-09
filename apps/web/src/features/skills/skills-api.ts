import type { SkillApiTransport } from "@sigo/skills/client";
import { useBotSkills as useSharedSkills, skillDetailQueryOptions } from "@sigo/skills/headless";
import { useQuery } from "@tanstack/react-query";

import {
  computerClient,
  environmentKey,
  workbenchProof,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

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
  const client = computerClient(useWorkbench(), environmentId);
  return useSharedSkills(
    environmentKey(client.target),
    createWebSkillTransport(client),
    botId,
    enabled,
  );
}

export function useSkillDetail(environmentId: string, botId: string, slugOrId: string | null) {
  const client = computerClient(useWorkbench(), environmentId);
  return useQuery(
    skillDetailQueryOptions(
      environmentKey(client.target),
      createWebSkillTransport(client),
      botId,
      slugOrId,
    ),
  );
}
