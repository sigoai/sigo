import { queryKeys } from "@sigo/state/react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";

import {
  canUseWebLease,
  getWebAccessLease,
  useWebAccessState,
  type WebAccessLease,
} from "../security/access-scopes.ts";
import { webSnapshotEnvironments } from "../security/offline-snapshot-db.ts";
import { deviceKeyEnvironments } from "./device-key.ts";

const REFRESH_MS = 60_000;

export interface TrustedComputers {
  readonly ids: readonly string[];
  /** Whether what this browser keeps of them was read. */
  readonly known: boolean;
}

/**
 * Computers that answered this browser in the last seven days and did not revoke it since. A device
 * key alone is no proof: it is made before the computer is asked for approval.
 */
export function useTrustedComputers(
  service: URL,
  accountId: string,
  /** The computer in front. Leaving one is when another can have joined the list. */
  inFront: string | undefined,
  /** The one in front, once it has answered this browser. */
  answering?: string,
): TrustedComputers {
  const { origin } = service;
  const answered = useAnsweredComputers(origin, answering);
  const { data: listed, isError } = useQuery({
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
  });
  return {
    ids: [...new Set([...(listed ?? []), ...answered])],
    known: listed !== undefined || isError,
  };
}

/**
 * Computers that answered in this tab, until one takes its access back. What this browser saved of them is written
 * later, and a person who leaves a computer at once must still find its Bots and its agents.
 */
function useAnsweredComputers(origin: string, answering: string | undefined): readonly string[] {
  const [leases, setLeases] = useState<ReadonlyMap<string, WebAccessLease>>(new Map());
  const held = answering && leases.get(answering);
  if (answering && !(held && canUseWebLease(held))) {
    const lease = getWebAccessLease({ origin, environmentId: answering });
    if (canUseWebLease(lease)) setLeases(new Map(leases).set(answering, lease));
  }
  const usable = useWebAccessState(() =>
    JSON.stringify([...leases].flatMap(([id, lease]) => (canUseWebLease(lease) ? [id] : []))),
  );
  return z.array(z.string()).parse(JSON.parse(usable));
}
