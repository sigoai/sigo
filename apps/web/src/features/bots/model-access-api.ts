import type { ModelAccessApiTransport } from "@sigo/model-access/client";
import {
  useModelAccessMutations as useSharedModelAccess,
  modelAccessOverviewQueryOptions,
} from "@sigo/model-access/headless";
import { useQuery } from "@tanstack/react-query";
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
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "ModelAccessRequestError";
    this.code = code;
    this.status = status;
  }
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
              error.response.status,
            );
          }
        }
        throw error;
      }
    },
  };
}

export function useModelAccessMutations(environmentId: string, botId?: string) {
  const client = computerClient(useWorkbench(), environmentId);
  return useSharedModelAccess(
    environmentKey(client.target),
    createWebModelAccessTransport(client),
    botId,
  );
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
