import { parseLayoutViews, type LayoutView } from "@sigo/layout/client";
import { offlineSnapshotMatches } from "@sigo/state";
import { queryKeys } from "@sigo/state/react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef } from "react";

import { listLayout, subscribeLayouts } from "../environment-api.ts";
import type { EnvironmentConnection } from "../environment/connection.ts";
import { mobileOfflineSnapshot } from "../security/offline-snapshot.ts";
import { layoutFailureState, type LayoutCore } from "./space-views.ts";
import { useLiveTopic } from "./use-live-topic.ts";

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
 * Live layouts for each core on a computer (SIGO-201 / SIGO-263). Query cache is keyed by computer and core:
 * - `enabled` is false when Spaces is hidden, the app is backgrounded, or the environment/local core is known offline, avoiding relay traffic;
 * - offline or identity-mismatched machine targets pause layout requests, preserve stale layouts, and resume automatically when back online;
 * - `recoveryToken` increments when the environment projection stream or core recovers, triggering an immediate reconciliation after an interruption.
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
        retry: false,
      };
    }),
  });

  const queryClient = useQueryClient();
  const ids = cores
    .filter(isCoreQueryable)
    .map(({ coreId }) => coreId)
    .sort();
  const snapshotKey = JSON.stringify(cores.map(({ coreId }) => coreId).sort());
  useEffect(() => {
    const snapshot = mobileOfflineSnapshot(connection.access, "layout:" + snapshotKey, 512 * 1024);
    const controller = new AbortController();
    void snapshot
      ?.read()
      .then((cached) => {
        if (!cached || controller.signal.aborted || connection.access?.signal.aborted) return;
        for (const [id, view] of Object.entries(parseLayoutViews(cached.value)))
          queryClient.setQueryData<LayoutView>(
            queryKeys.environment(connection.id, "layout", id),
            (previous) => previous ?? view,
          );
      })
      .catch(() => {});
    return () => controller.abort();
  }, [connection, queryClient, snapshotKey]);
  useLiveTopic<Record<string, LayoutView>>({
    connection,
    key: JSON.stringify(ids),
    active: enabled && ids.length > 0,
    async *subscribe(reader, signal) {
      const snapshot = mobileOfflineSnapshot(
        connection.access,
        "layout:" + JSON.stringify(ids),
        512 * 1024,
      );
      const cached = reader.seed ? undefined : await snapshot?.read();
      const seed = cached?.cursor ? { cursor: cached.cursor, value: cached.value } : undefined;
      if (signal.aborted) return;
      for await (const layouts of subscribeLayouts(connection, ids, reader, signal, seed)) {
        const current = reader.seed;
        snapshot?.save(
          layouts,
          offlineSnapshotMatches(layouts, current?.value) ? current?.cursor : undefined,
        );
        yield layouts;
      }
    },
    publish: (layouts) => {
      for (const [coreId, view] of Object.entries(layouts))
        queryClient.setQueryData<LayoutView>(
          queryKeys.environment(connection.id, "layout", coreId),
          (previous) => (previous && previous.version > view.version ? previous : view),
        );
    },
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
