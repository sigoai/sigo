import {
  clearQuotaWindow,
  deleteModelCredential,
  detectCliAgents,
  getModelAccessOverview,
  updateModelSlots,
  upsertModelCredential,
  type ModelAccessApiTransport,
} from "@sigo/model-access/client";
import type {
  UpdateModelSlotsRequest,
  UpsertModelCredentialRequest,
} from "@sigo/model-access/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HTTPError } from "ky";
import { z } from "zod";

import {
  computerClient,
  environmentKey,
  workbenchProof,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

const errorBodySchema = z.object({
  error: z.string().optional(),
  message: z.string().optional(),
});

/** Typed client error preserving Companion's stable error code and user-readable validation message. */
export class ModelAccessRequestError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ModelAccessRequestError";
    this.code = code;
  }
}

export function modelAccessOverviewQueryKey(client: EnvironmentClient, botId?: string) {
  return [
    "model-access",
    "overview",
    environmentKey(client.target),
    botId ?? "environment",
  ] as const;
}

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
          const parsed = errorBodySchema.safeParse(
            await error.response.json().catch(() => undefined),
          );
          if (parsed.success && (parsed.data.message || parsed.data.error)) {
            throw new ModelAccessRequestError(
              parsed.data.error ?? "model_request_failed",
              parsed.data.message ?? parsed.data.error ?? "Request failed.",
            );
          }
        }
        throw error;
      }
    },
  };
}

/** Fetch environment/Bot model credentials metadata, detected CLIs, slots, and quota status. */
export function useModelAccessOverview(environmentId: string, botId?: string, enabled = true) {
  const workbench = useWorkbench();
  const client = computerClient(workbench, environmentId);
  const transport = createWebModelAccessTransport(client);

  return useQuery({
    queryKey: modelAccessOverviewQueryKey(client, botId),
    queryFn: ({ signal }) => getModelAccessOverview(transport, botId ? { botId } : {}, signal),
    enabled,
    staleTime: 10_000,
    retry: false,
  });
}

/** Mutations for managing environment credentials, CLI detection, model slots, and quota windows. */
export function useModelAccessMutations(environmentId: string, botId?: string) {
  const workbench = useWorkbench();
  const queryClient = useQueryClient();
  const client = computerClient(workbench, environmentId);
  const transport = createWebModelAccessTransport(client);

  function invalidateOverview() {
    void queryClient.invalidateQueries({
      queryKey: ["model-access", "overview", environmentKey(client.target)],
    });
  }

  const detectClis = useMutation({
    mutationFn: () => detectCliAgents(transport),
    onSuccess: invalidateOverview,
  });

  const upsertCredential = useMutation({
    mutationFn: (request: UpsertModelCredentialRequest) =>
      upsertModelCredential(transport, request),
    onSuccess: invalidateOverview,
  });

  const deleteCredential = useMutation({
    mutationFn: (credentialId: string) => deleteModelCredential(transport, credentialId),
    onSuccess: invalidateOverview,
  });

  const updateSlots = useMutation({
    mutationFn: (request: UpdateModelSlotsRequest) =>
      updateModelSlots(transport, {
        ...(botId && !request.scopeId ? { scopeId: botId } : {}),
        ...request,
      }),
    onSuccess: invalidateOverview,
  });

  const clearQuota = useMutation({
    mutationFn: (subscriptionKey: string) => clearQuotaWindow(transport, { subscriptionKey }),
    onSuccess: invalidateOverview,
  });

  return {
    detectClis,
    upsertCredential,
    deleteCredential,
    updateSlots,
    clearQuota,
  };
}
