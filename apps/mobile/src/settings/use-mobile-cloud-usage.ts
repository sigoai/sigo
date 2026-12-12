import type { CloudPlanTier, CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { cloudUsageQueryOptions } from "@sigo/cloud-environments/headless";
import { useQuery } from "@tanstack/react-query";

import { readBearer } from "../account/account-client.ts";

/** User-facing label for a Cloud plan tier. */
export function formatPlanName(plan: CloudPlanTier | undefined): string {
  if (plan === "max") return "Max";
  if (plan === "pro") return "Pro";
  return "Free";
}

/**
 * Signed-in account's Cloud plan and daily runtime allowance on Mobile.
 * Uses the same `@sigo/cloud-environments/headless` query as Web/Desktop with the device's Bearer token.
 */
export function useMobileCloudUsage(service: URL): {
  readonly usage: CloudUsageSummary | null | undefined;
  readonly planLabel: string;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly refetch: () => Promise<unknown>;
} {
  const query = useQuery(
    cloudUsageQueryOptions(service.origin, async () => {
      const bearerToken = await readBearer(service);
      if (!bearerToken) return undefined;
      return { serviceOrigin: service.origin, bearerToken };
    }),
  );

  return {
    usage: query.data,
    planLabel: formatPlanName(query.data?.plan),
    isPending: query.isPending,
    isError: query.isError,
    refetch: query.refetch,
  };
}
