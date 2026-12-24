import type { AccountEnvironments } from "@sigo/relay/contract";

import { useAccountBotsFrom, type AccountBotEnvironmentInput } from "../../bots/bots-api.ts";
import { useCloudUsage } from "../../cloud/cloud-api.ts";
import type { EnvironmentSession } from "../../environment/environment-context.ts";

/** Bots of every computer of the account, cloud ones included. */
export function useSidebarBots(
  /** Reaches the account's computers; undefined while the account has none. */
  scope: EnvironmentSession | undefined,
  openEnvironmentId: string | undefined,
  computers: AccountEnvironments["environments"],
) {
  const usage = useCloudUsage().data;
  const metaById = new Map<string, AccountBotEnvironmentInput>();
  for (const cloud of usage?.environments ?? [])
    metaById.set(cloud.environmentId, {
      environmentId: cloud.environmentId,
      name: cloud.name,
      isCloud: true,
      cloudState: cloud.state,
      ...(usage?.exhausted && { quotaExhausted: true }),
    });
  for (const { id, name, online } of computers)
    metaById.set(id, {
      isCloud: false,
      ...metaById.get(id),
      environmentId: id,
      name,
      offline: !online,
    });
  const ids = new Set(metaById.keys());
  // The open computer has Bots to show before the account's list arrives.
  if (openEnvironmentId) ids.add(openEnvironmentId);
  return useAccountBotsFrom(scope, openEnvironmentId, [...ids], [...metaById.values()]);
}
