import { desktopDaemonStateSchema } from "@sigo/environment/contract";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { probeEnvironmentProjection } from "../environment/environment-projection.ts";
import { useLocalClient } from "../environment/use-local-environment.ts";
import type { DesktopWorkbench } from "./desktop-workbench.ts";
import { useDesktopBridge } from "./use-desktop-bridge.ts";

// Desktop keeps one connection to the local Host daemon (ADR-0083). A planned restart replaces it without any
// visible interruption: the page keeps its MessagePort, its screens, and its cursors, and only learns that a new
// connection exists. A longer stop is reported separately, by `useHostDaemonPresence`.

/** Invoked with the generation of every new Host daemon connection; returns an unsubscribe function. */
export function onDaemonConnected(
  desktop: DesktopWorkbench,
  listener: (generation: number) => void,
): () => void {
  return (
    desktop.onDaemonStateChange?.((input) => {
      const state = desktopDaemonStateSchema.safeParse(input);
      if (state.success && state.data.status === "connected") listener(state.data.generation);
    }) ?? (() => undefined)
  );
}

/** Subscriptions waiting to retry continue from their cursors now, and reads that the restart failed run again. */
export async function resumeLocalEnvironment(
  client: EnvironmentClient,
  queryClient: QueryClient,
): Promise<void> {
  const { environmentId } = client.target;
  probeEnvironmentProjection(client);
  await Promise.all([
    client.channel().then((channel) => channel.probe()),
    queryClient.refetchQueries({
      type: "active",
      predicate: ({ queryKey, state }) =>
        state.status === "error" &&
        queryKey.some((part) => typeof part === "string" && part.includes(environmentId)),
    }),
  ]);
}

/** Desktop: resume the local Environment whenever the main process connects to a Host daemon again. */
export function useDaemonReconnect(): void {
  const desktop = useDesktopBridge();
  const client = useLocalClient();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!desktop || !client) return;
    return onDaemonConnected(desktop, () => {
      resumeLocalEnvironment(client, queryClient).catch((error: unknown) => console.error(error));
    });
  }, [desktop, client, queryClient]);
}
