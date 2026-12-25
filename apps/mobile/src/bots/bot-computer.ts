import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { cloudUsageQueryOptions } from "@sigo/cloud-environments/headless";
import { useQuery } from "@tanstack/react-query";

import { useComputer } from "../account/use-computers.ts";
import { mobileCloudOptions } from "./cloud-snapshots.ts";

const CLOUD_USAGE_TIMING = { staleTime: 5_000, refetchInterval: 10_000 };

/** How much cloud time is left and which cloud computers run. */
export function useMobileCloudUsage(service: URL, enabled: boolean) {
  return useQuery(
    cloudUsageQueryOptions(
      service.origin,
      enabled ? () => mobileCloudOptions(service) : undefined,
      CLOUD_USAGE_TIMING,
    ),
  );
}

/**
 * Whether the computer of a Bot can answer now, from the account's list and the cloud usage. A
 * phone without an open connection to a computer says nothing about that computer.
 */
export function botComputerOnline(
  computer: { readonly id: string; readonly online: boolean },
  usage: CloudUsageSummary | undefined,
): boolean {
  if (!computer.online) return false;
  const cloud = usage?.environments.find((item) => item.environmentId === computer.id);
  return !cloud || (cloud.state === "running" && !usage?.exhausted);
}

/** The computer of an open Bot, current for as long as the Bot is on screen. */
export function useBotComputer(
  service: URL,
  environmentId: string,
): { readonly name: string; readonly online: boolean } {
  const computer = useComputer(service, environmentId);
  const usage = useMobileCloudUsage(service, computer !== undefined).data ?? undefined;
  // A Bot opened from a notification does not wait for the list: the connection itself finds out.
  if (!computer) return { name: "your computer", online: true };
  return { name: computer.name, online: botComputerOnline(computer, usage) };
}
