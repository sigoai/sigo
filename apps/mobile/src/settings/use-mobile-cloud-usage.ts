import type { CloudPlanTier, CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { cloudUsageQueryOptions } from "@sigo/cloud-environments/headless";
import { useQuery } from "@tanstack/react-query";

import { readBearer } from "../account/account-client.ts";

/** User-facing label for a Cloud plan tier. */
export function formatPlanName(plan: CloudPlanTier): string {
  if (plan === "max") return "Max";
  if (plan === "pro") return "Pro";
  return "Free";
}

/** Time on the cloud computer, short: `24 min`, `1 h`, `1 h 12 min`. */
export function formatCloudTime(seconds: number): string {
  const minutes = Math.round(Math.max(0, seconds) / 60);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/**
 * Signed-in account's Cloud plan and daily runtime allowance on Mobile.
 * Uses the same `@sigo/cloud-environments/headless` query as Web/Desktop with the device's Bearer token.
 */
export function useMobileCloudUsage(service: URL): {
  readonly usage: CloudUsageSummary | null | undefined;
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
    isError: query.isError,
    refetch: query.refetch,
  };
}
