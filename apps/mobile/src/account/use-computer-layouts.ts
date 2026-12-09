import type { LayoutView } from "@sigo/layout/client";
import { queryKeys } from "@sigo/state/react";
import { useQueries } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef } from "react";

import { listLayout } from "../environment-api.ts";
import type { EnvironmentConnection } from "../environment/connection.ts";
import { layoutFailureState, type LayoutCore } from "./space-views.ts";

/** Layout polling interval: mobile has no document push, so it polls every 5s and also refreshes immediately on projection recovery. */
const LAYOUT_REFRESH_MS = 5_000;

export interface ComputerLayouts {
  /** Layouts in the same order as the input cores; undefined until fetched. */
  views: (LayoutView | undefined)[];
  /** Local core layout fetch failed: UI shows a global reconnecting banner. Machine failures use their own status rows. */
  failed: boolean;
  /** Core IDs whose layout fetch failed; machine targets use this instead of escalating to a whole-computer failure banner. */
  failedCoreIds: ReadonlySet<string>;
  /** At least one core's layout has not loaded yet. */
  loading: boolean;
  retry: () => void;
}

function isCoreQueryable(core: LayoutCore): boolean {
  if (!core.machine || typeof core.machine !== "object") return true;
  const state = "state" in core.machine ? core.machine.state : undefined;
  return state === undefined || state === "connected";
}

/**
 * Shared layouts for each core on a computer (SIGO-201 / SIGO-263). Query cache is keyed by computer and core:
 * - `enabled` is false when Spaces is hidden, the app is backgrounded, or the environment/local core is known offline, avoiding relay traffic;
 * - offline or identity-mismatched machine targets pause layout requests, preserve stale layouts, and resume automatically when back online;
 * - `recoveryToken` increments when the environment projection stream or core recovers, triggering an immediate refetch without waiting for the next interval.
 */
export function useComputerLayouts(
  connection: EnvironmentConnection,
  cores: readonly LayoutCore[],
  enabled: boolean,
  recoveryToken = 0,
): ComputerLayouts {
  const queries = useQueries({
    queries: cores.map((core) => {
      const coreEnabled = enabled && isCoreQueryable(core);
      return {
        queryKey: queryKeys.environment(connection.id, "layout", core.coreId),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          listLayout(connection, core.coreId, signal),
        enabled: coreEnabled,
        refetchInterval: coreEnabled ? LAYOUT_REFRESH_MS : false,
        retry: false,
      };
    }),
  });

  const lastRecovery = useRef(recoveryToken);
  const refetchAll = useEffectEvent(() => {
    for (const [index, query] of queries.entries()) {
      const core = cores[index];
      if (core && isCoreQueryable(core)) {
        void query.refetch();
      }
    }
  });
  useEffect(() => {
    if (!enabled || recoveryToken === lastRecovery.current) return;
    lastRecovery.current = recoveryToken;
    refetchAll();
  }, [enabled, recoveryToken]);

  const failedCoreIds = new Set(
    cores.flatMap(({ coreId }, index) => (queries[index]?.isError ? [coreId] : [])),
  );
  return {
    views: queries.map(({ data }) => data),
    ...layoutFailureState(cores, failedCoreIds),
    loading: queries.some((query, index) => {
      const core = cores[index];
      return Boolean(core && isCoreQueryable(core) && query.isPending);
    }),
    retry: () => {
      refetchAll();
    },
  };
}
