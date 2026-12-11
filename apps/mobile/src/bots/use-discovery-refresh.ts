import type { BotModelReadiness } from "@sigo/bots/contract";
import { claimDiscoveryRefresh, useModelAccessMutations } from "@sigo/model-access/headless";
import { useEffect } from "react";
import { AppState } from "react-native";

import { createMobileBotTransport } from "../environment-api.ts";
import { relayConnectionFor } from "../environment/relay.ts";

function useDetect(service: URL, environmentId: string) {
  const connection = relayConnectionFor(service, environmentId);
  const { mutate } = useModelAccessMutations(
    connection.id,
    createMobileBotTransport(connection),
  ).detectClis;
  return { key: connection.id, mutate };
}

/**
 * Refresh host runtime discovery on the Bot's computer when Bot settings open (ADR-0057), so an
 * agent installed or signed in elsewhere shows up without a manual scan.
 */
export function useDiscoveryRefreshOnMount(service: URL, environmentId: string): void {
  const { key, mutate } = useDetect(service, environmentId);
  // Not throttled and not counted against the foreground throttle: opening settings always checks.
  useEffect(() => {
    mutate();
  }, [key, mutate]);
}

/**
 * Refresh host runtime discovery when the app returns to the foreground while a Bot is open
 * (ADR-0057), at most once per `DISCOVERY_REFRESH_INTERVAL_MS`.
 */
export function useDiscoveryRefreshOnForeground(service: URL, environmentId: string): void {
  const { key, mutate } = useDetect(service, environmentId);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active" && claimDiscoveryRefresh(key)) mutate();
    });
    return () => subscription.remove();
  }, [key, mutate]);
}

/** Refetch the per-plan rows whenever the Bot stream pushes a new readiness (its inputs changed). */
export function useRefetchOnReadinessPush(
  modelReadiness: BotModelReadiness | undefined,
  refetch: () => Promise<unknown>,
): void {
  const pushed = modelReadiness ? JSON.stringify(modelReadiness) : "";
  useEffect(() => {
    if (pushed) void refetch();
  }, [pushed, refetch]);
}
