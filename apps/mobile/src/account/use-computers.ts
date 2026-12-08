import type { AccountEnvironments } from "@sigo/relay/contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";

import { accountApi, AccountSessionExpired } from "./account-api.ts";

/** Background refresh interval for "My computers": updates online/offline state in the list and Inbox. */
const REFRESH_MS = 10_000;

export type Computer = AccountEnvironments["environments"][number];

/** Computers under the account (shared query between Spaces "My computers" and Inbox multi-computer subscriptions). */
export function useComputers(service: URL, onExpired: () => void) {
  const query = useQuery({
    queryKey: ["account-environments", service.origin],
    queryFn: ({ signal }) => accountApi(service).readEnvironments(signal),
    refetchInterval: REFRESH_MS,
    // Keep the previous list when background refresh fails and retry next interval.
    retry: false,
  });
  const expired = query.error instanceof AccountSessionExpired;
  const onSessionExpired = useEffectEvent(onExpired);
  // Session expiry is an external account state change: notify caller to return to sign-in.
  useEffect(() => {
    if (expired) onSessionExpired();
  }, [expired]);
  return {
    computers: query.data,
    readAt: query.dataUpdatedAt,
    failed: query.isError && !expired,
    retry: () => void query.refetch(),
  };
}
