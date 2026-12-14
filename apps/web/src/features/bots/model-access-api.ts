import {
  ModelAccessRequestError,
  parseModelAccessErrorBody,
  type ModelAccessApiTransport,
} from "@sigo/model-access/client";
import {
  credentialBalanceQueryOptions,
  useModelAccessMutations as useSharedModelAccess,
  modelAccessOverviewQueryOptions,
} from "@sigo/model-access/headless";
import { useQuery } from "@tanstack/react-query";
import { HTTPError } from "ky";

import {
  computerClient,
  environmentKey,
  workbenchProof,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

export { ModelAccessRequestError };

/** Build a `ModelAccessApiTransport` over an `EnvironmentClient` (reuses `"bots"` access proof). */
export function createWebModelAccessTransport(client: EnvironmentClient): ModelAccessApiTransport {
  return {
    async postJson(path, body, signal) {
      const { proof, lease } = await workbenchProof(client, "bots", signal, { join: true });
      try {
        return await lease.api
          .post(path, {
            json: { ...proof, ...body },
            ...(signal && { signal }),
          })
          .json();
      } catch (error: unknown) {
        if (error instanceof HTTPError) {
          const parsed = parseModelAccessErrorBody(
            await error.response.json().catch(() => undefined),
          );
          if (parsed) {
            throw new ModelAccessRequestError(
              parsed.code,
              parsed.message,
              error.response.status,
              parsed.normalizedError,
            );
          }
        }
        throw error;
      }
    },
  };
}

export function useModelAccessMutations(environmentId: string) {
  const client = computerClient(useWorkbench(), environmentId);
  return useSharedModelAccess(environmentKey(client.target), createWebModelAccessTransport(client));
}

export function useModelAccessOverview(environmentId: string, botId?: string, enabled = true) {
  const client = computerClient(useWorkbench(), environmentId);
  return useQuery(
    modelAccessOverviewQueryOptions(
      environmentKey(client.target),
      createWebModelAccessTransport(client),
      botId,
      enabled,
    ),
  );
}

export function useCredentialBalance(environmentId: string, credentialId: string, enabled = true) {
  const client = computerClient(useWorkbench(), environmentId);
  return useQuery(
    credentialBalanceQueryOptions(
      environmentKey(client.target),
      createWebModelAccessTransport(client),
      credentialId,
      enabled,
    ),
  );
}
