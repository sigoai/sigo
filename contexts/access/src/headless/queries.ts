import { queryKeys } from "@sigo/state/react";
import {
  skipToken,
  useMutation,
  useQueryClient,
  type QueryKey,
  type UseMutationResult,
  type UseQueryOptions,
} from "@tanstack/react-query";

import {
  OWNER_ACCESS_PATHS,
  ownerDevicesSchema,
  trustedDevicesSchema,
  type AccessPolicy,
  type OwnerDevices,
  type TrustedDevices,
} from "../contract.ts";

export type AccessScope =
  | { readonly kind: "environment"; readonly key: string }
  | { readonly kind: "host"; readonly key: string };

export function accessQueryKey(scope: AccessScope, ...parts: readonly string[]): QueryKey {
  return scope.kind === "host"
    ? queryKeys.host("access", scope.key, ...parts)
    : queryKeys.environment(scope.key, "access", ...parts);
}

export type DeviceAction =
  | { action: "confirm" | "revoke" | "approve" | "deny"; deviceId: string }
  | { action: "policy"; policy: AccessPolicy };
export type OwnerDeviceAction = DeviceAction | { action: "restore"; deviceId: string };

export interface OwnerAccessTransport {
  read(path: string, signal: AbortSignal): Promise<unknown>;
  write(path: string, body: { deviceId: string } | { policy: AccessPolicy }): Promise<void>;
}

const DEVICES_REFRESH_MS = 5_000;

export function ownerDevicesQueryOptions(
  scope: AccessScope,
  transport?: OwnerAccessTransport,
): UseQueryOptions<OwnerDevices> {
  return {
    queryKey: accessQueryKey(scope, "owner-devices"),
    queryFn: transport
      ? async ({ signal }) =>
          ownerDevicesSchema.parse(await transport.read(OWNER_ACCESS_PATHS.devices, signal))
      : skipToken,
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
  read: (signal: AbortSignal) => Promise<unknown>,
  enabled: boolean,
): UseQueryOptions<TrustedDevices> {
  return trustedAccessQueryOptions(
    scope,
    "devices",
    async (signal) => trustedDevicesSchema.parse(await read(signal)),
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
  transport: OwnerAccessTransport | undefined,
): UseMutationResult<void, Error, OwnerDeviceAction> {
  return useAccessMutation(scope, (input: OwnerDeviceAction) => {
    if (!transport) throw new Error("Missing local environment.");
    return transport.write(
      OWNER_ACCESS_PATHS[input.action],
      input.action === "policy" ? { policy: input.policy } : { deviceId: input.deviceId },
    );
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
