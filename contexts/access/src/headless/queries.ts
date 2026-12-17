import { queryKeys } from "@sigo/state/react";
import {
  skipToken,
  useMutation,
  useQueryClient,
  type QueryKey,
  type UseMutationResult,
  type UseQueryOptions,
} from "@tanstack/react-query";

import type { OwnerAccessAction, OwnerDevices, TrustedDevices } from "../contract.ts";

export type AccessScope =
  | { readonly kind: "environment"; readonly key: string }
  | { readonly kind: "host"; readonly key: string };

export function accessQueryKey(scope: AccessScope, ...parts: readonly string[]): QueryKey {
  return scope.kind === "host"
    ? queryKeys.host("access", scope.key, ...parts)
    : queryKeys.environment(scope.key, "access", ...parts);
}

/** Typed Local owner Access calls for one computer. */
export interface OwnerAccessPort {
  list(signal: AbortSignal): Promise<OwnerDevices>;
  apply(action: OwnerAccessAction): Promise<void>;
}

const DEVICES_REFRESH_MS = 5_000;

export function ownerDevicesQueryOptions(
  scope: AccessScope,
  port?: OwnerAccessPort,
): UseQueryOptions<OwnerDevices> {
  return {
    queryKey: accessQueryKey(scope, "owner-devices"),
    queryFn: port ? ({ signal }) => port.list(signal) : skipToken,
    retry: false,
    refetchInterval: DEVICES_REFRESH_MS,
  };
}

export function trustedAccessQueryOptions<T>(
  scope: AccessScope,
  view: "devices" | "notices",
  read: (signal: AbortSignal) => Promise<T>,
  refetchInterval: UseQueryOptions<T>["refetchInterval"],
  enabled = true,
): UseQueryOptions<T> {
  return {
    queryKey: accessQueryKey(scope, view),
    queryFn: ({ signal }) => read(signal),
    enabled,
    retry: false,
    ...(refetchInterval !== undefined && { refetchInterval }),
  };
}

export function trustedDevicesQueryOptions(
  scope: AccessScope,
  read: (signal: AbortSignal) => Promise<TrustedDevices>,
  enabled: boolean,
): UseQueryOptions<TrustedDevices> {
  return trustedAccessQueryOptions(
    scope,
    "devices",
    read,
    enabled ? DEVICES_REFRESH_MS : false,
    enabled,
  );
}

export function useAccessMutation<T>(
  scope: AccessScope,
  write: (variables: T) => Promise<void>,
): UseMutationResult<void, Error, T> {
  const client = useQueryClient();
  const queryKey = accessQueryKey(scope);
  return useMutation({
    mutationKey: queryKey,
    mutationFn: write,
    retry: false,
    networkMode: "always",
    // A failed response can race with device expiry or a successful write. Re-read actual state.
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
}

export function useOwnerDeviceAction(
  scope: AccessScope,
  port: OwnerAccessPort | undefined,
): UseMutationResult<void, Error, OwnerAccessAction> {
  return useAccessMutation(scope, (action: OwnerAccessAction) => {
    if (!port) throw new Error("Missing local environment.");
    return port.apply(action);
  });
}

export function useRefreshOwnerDevices(scope: AccessScope): () => void {
  const client = useQueryClient();
  return () =>
    void client.invalidateQueries({
      queryKey: accessQueryKey(scope, "owner-devices"),
      exact: true,
    });
}
