import { ModelAccessRequestError } from "@sigo/model-access/client";
import {
  credentialBalanceQueryOptions,
  useModelAccessMutations as useSharedModelAccess,
  modelAccessOverviewQueryOptions,
} from "@sigo/model-access/headless";
import { useQuery } from "@tanstack/react-query";

import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

export { ModelAccessRequestError };

export function useModelAccessMutations(environmentId: string) {
  const client = computerClient(useWorkbench(), environmentId);
  return useSharedModelAccess(environmentKey(client.target), client.rpc);
}

export function useModelAccessOverview(environmentId: string, botId?: string, enabled = true) {
  const client = computerClient(useWorkbench(), environmentId);
  return useQuery(
    modelAccessOverviewQueryOptions(environmentKey(client.target), client.rpc, botId, enabled),
  );
}

export function useCredentialBalance(environmentId: string, credentialId: string, enabled = true) {
  const client = computerClient(useWorkbench(), environmentId);
  return useQuery(
    credentialBalanceQueryOptions(environmentKey(client.target), client.rpc, credentialId, enabled),
  );
}
