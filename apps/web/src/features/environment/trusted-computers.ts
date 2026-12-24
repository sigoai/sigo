import { queryKeys } from "@sigo/state/react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { webSnapshotEnvironments } from "../security/offline-snapshot-db.ts";
import { deviceKeyEnvironments } from "./device-key.ts";

const REFRESH_MS = 60_000;

/**
 * Computers that answered this browser in the last seven days and did not revoke it since. A device
 * key alone is no proof: it is made before the computer is asked for approval.
 */
export function useTrustedComputers(
  service: URL,
  accountId: string,
  /** The computer in front. Leaving one is when another can have joined the list. */
  inFront: string | undefined,
): readonly string[] {
  const { origin } = service;
  return (
    useQuery({
      queryKey: queryKeys.service(origin, "trusted-computers", accountId, inFront ?? ""),
      async queryFn() {
        const [keys, seen] = await Promise.all([
          deviceKeyEnvironments(origin),
          webSnapshotEnvironments(origin, accountId),
        ]);
        return keys.filter((id) => seen.includes(id));
      },
      placeholderData: keepPreviousData,
      staleTime: 0,
      // Another tab may have been let in meanwhile.
      refetchInterval: REFRESH_MS,
      refetchOnWindowFocus: true,
      retry: false,
    }).data ?? []
  );
}
