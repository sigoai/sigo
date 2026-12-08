import { queryKeys } from "@sigo/state/react";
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
  };
}

function cloudStatusQueryKey(
  origin: string,
  environmentId: string,
): readonly ["service", string, "cloud", "status", string] {
  return queryKeys.service(origin, "cloud", "status", environmentId);
}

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
  randomBytes: (length: number) => Uint8Array,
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
      const environmentId =
        input.environmentId ??
        Array.from(randomBytes(12), (byte) => byte.toString(16).padStart(2, "0")).join("");
      return createCloudEnvironment(options, {
        environmentId,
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
