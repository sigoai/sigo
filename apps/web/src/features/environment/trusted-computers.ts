import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";

import { webSnapshotEnvironments } from "../security/offline-snapshot-db.ts";
import { deviceKeyEnvironments } from "./device-key.ts";

const REFRESH_MS = 60_000;

/** A key permits a silent attempt. Only a computer that answered can be treated as trusted. */
export function useComputerKeys(
  service: URL,
  accountId: string,
  /** The computer in front. Leaving one is when another can have joined the list. */
  inFront: string | undefined,
) {
  const { origin } = service;
  return useQuery({
    queryKey: queryKeys.service(origin, "computer-keys", accountId, inFront ?? ""),
    async queryFn() {
      const [keys, seen] = await Promise.all([
        deviceKeyEnvironments(origin),
        // The display cache can expire or fail independently of the device keys.
        webSnapshotEnvironments(origin, accountId).catch((): string[] => []),
      ]);
      return { keys, seen };
    },
    placeholderData: (previous, query) =>
      query?.queryKey[1] === origin && query.queryKey[3] === accountId ? previous : undefined,
    staleTime: 0,
    // Another tab may have been let in meanwhile.
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

/** Settings may read a computer that answered this browser in the last seven days. */
export function useTrustedComputers(service: URL, accountId: string, inFront: string | undefined) {
  const data = useComputerKeys(service, accountId, inFront).data;
  return data?.keys.filter((id) => data.seen.includes(id)) ?? [];
}
