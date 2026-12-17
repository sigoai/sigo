import {
  daemonDegradedModuleSchema,
  desktopDaemonStateSchema,
  type DaemonDegradedModule,
  type DesktopDaemonState,
} from "@sigo/environment/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";

import { sharedBridgeSubscription } from "./shared-bridge-subscription.ts";
import { useDesktopBridge } from "./use-desktop-bridge.ts";

// What Desktop knows about the Host daemon of this computer (ADR-0083): the state of its one connection, and the modules
// that are degraded while it serves. Both work with no Environment channel, so Settings can explain an offline computer.

const daemonStateKey = ["desktop-daemon-state"] as const;
const degradedModulesKey = ["desktop-daemon-degraded"] as const;

const diagnosticsSchema = z.object({ degraded: z.array(daemonDegradedModuleSchema) });

const subscribeDaemonState = sharedBridgeSubscription(
  (desktop, queryClient) =>
    desktop.onDaemonStateChange?.((input) => {
      const state = desktopDaemonStateSchema.safeParse(input);
      if (!state.success) return;
      // A first read that is still on its way must not replace this newer state.
      void queryClient.cancelQueries({ queryKey: daemonStateKey });
      queryClient.setQueryData(daemonStateKey, state.data);
      if (state.data.status !== "connected") return;
      queryClient.setQueryData(degradedModulesKey, state.data.hello.degraded);
      void queryClient.invalidateQueries({ queryKey: degradedModulesKey });
    }) ?? (() => undefined),
);

/** State of Desktop's connection to the local Host daemon; undefined in browsers and until the first read. */
export function useDaemonState(): DesktopDaemonState | undefined {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  const daemon = desktop?.daemon;
  useEffect(
    () => (desktop ? subscribeDaemonState(desktop, queryClient) : undefined),
    [desktop, queryClient],
  );
  return useQuery({
    queryKey: daemonStateKey,
    queryFn: async () => desktopDaemonStateSchema.parse(await daemon?.state?.()),
    enabled: daemon?.state !== undefined,
    staleTime: Infinity,
    retry: false,
  }).data;
}

const NO_MODULES: readonly DaemonDegradedModule[] = [];
/** How often an open list of degraded modules is read again, so a finished recovery clears it. */
const DEGRADED_REFRESH_MS = 5_000;

/**
 * Degraded modules of the serving Host daemon. `Hello` reports them once per connection, so they are read again whenever
 * a consumer mounts or the window comes back; `follow` also repeats the read while some are listed. A healthy computer
 * is never polled.
 */
export function useDegradedModules({ follow = false } = {}): readonly DaemonDegradedModule[] {
  const desktop = useDesktopBridge();
  const state = useDaemonState();
  const connected = state?.status === "connected";
  const query = useQuery({
    queryKey: degradedModulesKey,
    queryFn: async () => diagnosticsSchema.parse(await desktop?.daemon?.diagnostics()).degraded,
    enabled: connected,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    retry: false,
    refetchInterval: ({ state: { data } }) =>
      follow && data && data.length > 0 ? DEGRADED_REFRESH_MS : false,
  });
  if (connected) return query.data ?? state.hello.degraded;
  if (state?.status === "reconnecting") return query.data ?? state.lastHello.degraded;
  return NO_MODULES;
}
