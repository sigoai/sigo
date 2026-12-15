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
import { createLoopbackChannelCarrier } from "@sigo/relay/channel-client";
import { useQuery } from "@tanstack/react-query";
import { HTTPError } from "ky";

import { pageOrigin } from "../account/page-location.ts";
import { DAEMON_PROTOCOL } from "../environment/daemon-protocol.ts";
import {
  computerClient,
  environmentKey,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

export { ModelAccessRequestError };

/** Build a `ModelAccessApiTransport` over an `EnvironmentClient` (reuses `"bots"` access proof). */
export function createWebModelAccessTransport(client: EnvironmentClient): ModelAccessApiTransport {
  const orpcTransport: ModelAccessApiTransport = {
    async postJson(path, body, signal) {
      try {
        return await client.api
          .post(path, {
            json: { ...body },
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

  if (DAEMON_PROTOCOL !== "proto" || client.target.via !== "local") {
    return orpcTransport;
  }

  return {
    async postJson(path, body, signal) {
      const { createProtoModelAccessTransport, PROTO_MODEL_ACCESS_PATHS } =
        await import("./model-access-proto.ts");
      if (!PROTO_MODEL_ACCESS_PATHS.has(path)) {
        return orpcTransport.postJson(path, body, signal);
      }
      const transport = createProtoModelAccessTransport(
        (active) =>
          createLoopbackChannelCarrier(
            new URL(pageOrigin()),
            active ?? new AbortController().signal,
          ),
        orpcTransport,
      );
      return transport.postJson(path, body, signal);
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
