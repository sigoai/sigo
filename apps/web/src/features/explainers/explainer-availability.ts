import { EXPLAINER_AVAILABILITY_PATH } from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";

import { useBrowserAccountSession } from "../account/account-session.ts";
import {
  useAccountScope,
  useAccountTransport,
  type AccountTransport,
} from "../account/account-transport.ts";
import { useDesktopHost, useDesktopHostSnapshot } from "../desktop-host/use-desktop-host.ts";
import {
  canUseWebLease,
  getWebAccessLease,
  useWebAccessState,
  withWebSnapshotLock,
} from "../security/access-scopes.ts";
import { explainerAvailabilityKey } from "./explainer-local-availability.ts";

export async function probeExplainerAvailability(
  transport: AccountTransport,
  signal?: AbortSignal,
): Promise<boolean | undefined> {
  const url = new URL(EXPLAINER_AVAILABILITY_PATH, transport.origin);
  const response = await transport.fetch(new Request(url, { signal: signal ?? null }));
  if (response.status === 204) return true;
  if (response.status === 404 || response.status === 401) return false;
  return undefined;
}

function readCachedAvailability(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function useExplainerAccess() {
  const { service } = useAccountScope();
  const transport = useAccountTransport();
  const desktopHost = useDesktopHost();
  const desktopSnapshot = useDesktopHostSnapshot(desktopHost);
  const browser = useBrowserAccountSession(desktopHost ? undefined : service).data;
  const origin = service?.origin;
  const accountId = desktopHost ? desktopSnapshot?.accountId : browser?.user.id;
  const lease = origin && accountId ? getWebAccessLease({ origin, environmentId: "" }) : undefined;
  const authorized = useWebAccessState(
    () => Boolean(lease && canUseWebLease(lease)),
    () => false,
  );
  const key = origin && accountId ? explainerAvailabilityKey(origin, accountId) : undefined;
  const query = useQuery({
    queryKey: queryKeys.service(origin ?? "", "explainer-availability", accountId ?? ""),
    queryFn: async ({ signal }) => {
      if (!transport || !lease || !key) throw new Error("Sign in to read Explainers");
      const response = await probeExplainerAvailability(transport, signal);
      if (response === undefined) throw new Error("Explainers are unavailable");
      if (!signal.aborted) {
        await withWebSnapshotLock(transport.origin, async () => {
          if (!canUseWebLease(lease) || signal.aborted) return;
          try {
            if (response) localStorage.setItem(key, "1");
            else localStorage.removeItem(key);
          } catch {
            // The cached flag is optional when local storage is disabled.
          }
        });
      }
      return response;
    },
    enabled: Boolean(transport && key && authorized),
    staleTime: 30_000,
    refetchInterval: 30_000,
    networkMode: "always",
    retry: false,
  });

  return {
    origin,
    transport,
    accountId,
    lease,
    enabled: Boolean(authorized && (query.data ?? (key && readCachedAvailability(key)))),
    pending: query.isFetching && query.data === undefined,
    retry: query.refetch,
  };
}
