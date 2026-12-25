import { queryKeys, type ScopeCleanupParticipant } from "@sigo/state/react";
import {
  skipToken,
  useMutation,
  useQueryClient,
  type UseMutationResult,
  type UseQueryOptions,
} from "@tanstack/react-query";

import {
  createCloudEnvironment,
  fetchCloudEnvironmentStatus,
  fetchCloudUsage,
  type CloudClientOptions,
} from "../client.ts";
import type { CloudEnvironmentStatus, CloudUsageSummary } from "../contract.ts";

type ResolveCloudClient = () =>
  | CloudClientOptions
  | undefined
  | Promise<CloudClientOptions | undefined>;

export function cloudUsageQueryKey(origin: string): readonly ["service", string, "cloud", "usage"] {
  return queryKeys.service(origin, "cloud", "usage");
}

export function cloudUsageQueryOptions(
  origin: string,
  client: ResolveCloudClient | undefined,
  timing?: { staleTime: number; refetchInterval: number },
): UseQueryOptions<CloudUsageSummary | null> {
  return {
    queryKey: cloudUsageQueryKey(origin),
    queryFn: client
      ? async ({ signal }) => {
          const options = await client();
          signal.throwIfAborted();
          return options ? fetchCloudUsage(options, signal) : null;
        }
      : skipToken,
    staleTime: timing?.staleTime ?? 15_000,
    refetchInterval: timing?.refetchInterval ?? 30_000,
    // Many views show the usage. After a failure the timer asks again; each view that mounts does not.
    retryOnMount: false,
  };
}

function cloudStatusQueryKey(
  origin: string,
  environmentId: string,
): readonly ["service", string, "cloud", "status", string] {
  return queryKeys.service(origin, "cloud", "status", environmentId);
}

/** An Environment revoke also erases that Environment's cloud status, which lives under its Service. */
export const cloudStatusCleanup: ScopeCleanupParticipant = {
  owns: (key, scope) =>
    scope.kind === "environment" &&
    key[0] === "service" &&
    key[1] === scope.origin &&
    key[2] === "cloud" &&
    key[3] === "status" &&
    key[4] === scope.environmentId,
};

export function cloudEnvironmentStatusQueryOptions(
  origin: string,
  environmentId: string,
  client: ResolveCloudClient | undefined,
): UseQueryOptions<CloudEnvironmentStatus | null> {
  return {
    queryKey: cloudStatusQueryKey(origin, environmentId),
    queryFn: client
      ? async ({ signal }) => {
          const options = await client();
          signal.throwIfAborted();
          return options ? fetchCloudEnvironmentStatus(options, environmentId, signal) : null;
        }
      : skipToken,
  };
}

export interface ProvisionCloudEnvironmentInput {
  readonly name?: string | undefined;
  readonly environmentId?: string | undefined;
}

export function useProvisionCloudEnvironment(
  origin: string,
  client: ResolveCloudClient,
  newEnvironmentId: () => string,
  refreshComputers: () => Promise<void>,
): UseMutationResult<CloudEnvironmentStatus, Error, ProvisionCloudEnvironmentInput> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: queryKeys.service(origin, "cloud", "provision"),
    retry: false,
    networkMode: "always",
    async mutationFn(input) {
      const options = await client();
      if (!options) throw new Error("Sign in to provision a cloud environment.");
      return createCloudEnvironment(options, {
        environmentId: input.environmentId ?? newEnvironmentId(),
        name: input.name?.trim() || "Cloud environment",
      });
    },
    async onSuccess(environment) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: cloudUsageQueryKey(origin), exact: true }),
        queryClient.invalidateQueries({
          queryKey: cloudStatusQueryKey(origin, environment.environmentId),
          exact: true,
        }),
        refreshComputers(),
      ]);
    },
  });
}
