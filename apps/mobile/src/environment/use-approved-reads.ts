import { queryKeys } from "@sigo/state/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { ApprovalPending } from "./join.ts";
import { relayConnectionFor } from "./relay.ts";

/**
 * Repeat the visible reads that failed because the computer had not approved this device yet.
 * Only the foreground computer asks for approval, so only its reads can wait for one.
 */
export function useApprovedReads(service: URL, environmentId: string | undefined): void {
  const queries = useQueryClient();
  useEffect(() => {
    if (!environmentId) return;
    const connection = relayConnectionFor(service, environmentId);
    return connection.observeLive(() => {
      void queries.refetchQueries({
        queryKey: queryKeys.environment(connection.id),
        type: "active",
        predicate: ({ state }) => state.error instanceof ApprovalPending,
      });
    });
  }, [queries, service, environmentId]);
}
