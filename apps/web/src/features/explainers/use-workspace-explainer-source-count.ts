import { sharedExplainersPath, sharedSourceComparisonSchema } from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";

import { canUseWebLease } from "../security/access-scopes.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";

export function useSharedSourceCount(
  access: ReturnType<typeof useExplainerAccess>,
  workspaceId: string,
  entryId: string,
  version: number | undefined,
) {
  const { transport, lease, origin, accountId } = access;
  return useQuery({
    queryKey: queryKeys.service(
      origin ?? "",
      "workspace-explainer-source-count",
      accountId ?? "",
      workspaceId,
      entryId,
      version ?? 0,
    ),
    enabled: Boolean(transport && lease && version && canUseWebLease(lease)),
    retry: false,
    staleTime: 30_000,
    refetchInterval: 30_000,
    queryFn: async ({ signal }) => {
      if (!transport || !lease || !version || !canUseWebLease(lease)) return null;
      const url = new URL(sharedExplainersPath(workspaceId, entryId), transport.origin);
      url.searchParams.set("version", String(version));
      url.searchParams.set("sourceComparison", "1");
      const response = await transport.fetch(
        new Request(url, { signal: AbortSignal.any([signal, lease.signal]) }),
      );
      if (!response.ok || !canUseWebLease(lease)) return null;
      return sharedSourceComparisonSchema.parse(await response.json()).changed;
    },
  });
}
