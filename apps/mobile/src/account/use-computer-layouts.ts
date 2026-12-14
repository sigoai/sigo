import { parseLayoutViews, type LayoutView } from "@sigo/layout/client";
import { offlineSnapshotMatches } from "@sigo/state";
import { queryKeys } from "@sigo/state/react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";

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
 * - Cursor-capable connections use the subscription for initial state and recovery.
 * - The recovery token reconciles request-only connections after an interruption.
 */
export function useComputerLayouts(
  connection: EnvironmentConnection,
  cores: readonly LayoutCore[],
  enabled: boolean,
  recoveryToken = 0,
): ComputerLayouts {
  const streaming = connection.topic !== undefined;
  const [retryToken, setRetryToken] = useState(0);
  const [liveResult, setLiveResult] = useState<{
    connection: EnvironmentConnection;
    key: string;
    missing: ReadonlySet<string>;
  }>();
  const queries = useQueries({
    queries: cores.map((core) => {
      const coreEnabled = enabled && isCoreQueryable(core);
      return {
        queryKey: queryKeys.environment(connection.id, "layout", core.coreId),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          listLayout(connection, core.coreId, signal),
        enabled: coreEnabled && !streaming,
        retry: false,
      };
    }),
  });

  const queryClient = useQueryClient();
  const ids = cores
    .filter(isCoreQueryable)
    .map(({ coreId }) => coreId)
    .sort();
  const topicKey = JSON.stringify(ids);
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
    key: topicKey,
    active: enabled && ids.length > 0,
    retryToken,
    async *subscribe(reader, signal) {
      const snapshot = mobileOfflineSnapshot(connection.access, "layout:" + topicKey, 512 * 1024);
      const cached = reader.seed ? undefined : await snapshot?.read();
      const seed = cached?.cursor ? { cursor: cached.cursor, value: cached.value } : undefined;
      if (signal.aborted) return;
      try {
        for await (const layouts of subscribeLayouts(connection, ids, reader, signal, seed)) {
          const current = reader.seed;
          snapshot?.save(
            layouts,
            offlineSnapshotMatches(layouts, current?.value) ? current?.cursor : undefined,
          );
          yield layouts;
        }
      } catch (error) {
        if (!signal.aborted && streaming) {
          setLiveResult({ connection, key: topicKey, missing: new Set(ids) });
        }
        throw error;
      }
    },
    publish: (layouts) => {
      if (streaming)
        setLiveResult({
          connection,
          key: topicKey,
          missing: new Set(ids.filter((id) => !Object.hasOwn(layouts, id))),
        });
      for (const [coreId, view] of Object.entries(layouts))
        queryClient.setQueryData<LayoutView>(
          queryKeys.environment(connection.id, "layout", coreId),
          (previous) => (previous && previous.version > view.version ? previous : view),
        );
    },
  });

  const lastRecovery = useRef(recoveryToken);
  function refetchAll() {
    for (const [index, query] of queries.entries()) {
      const core = cores[index];
      if (core && isCoreQueryable(core)) {
        void query.refetch();
      }
    }
  }
  const refetchAfterRecovery = useEffectEvent(refetchAll);
  useEffect(() => {
    if (!enabled || streaming || recoveryToken === lastRecovery.current) return;
    lastRecovery.current = recoveryToken;
    refetchAfterRecovery();
  }, [enabled, recoveryToken, streaming]);

  const current =
    liveResult?.connection === connection && liveResult.key === topicKey ? liveResult : undefined;
  const failedCoreIds = streaming
    ? (current?.missing ?? new Set<string>())
    : new Set(cores.flatMap(({ coreId }, index) => (queries[index]?.isError ? [coreId] : [])));
  return {
    views: queries.map(({ data }) => data),
    ...layoutFailureState(cores, failedCoreIds),
    loading: queries.some((query, index) => {
      const core = cores[index];
      return Boolean(core && isCoreQueryable(core) && query.isPending && (!streaming || !current));
    }),
    retry: () => {
      if (streaming) {
        setLiveResult(undefined);
        setRetryToken((token) => token + 1);
      } else refetchAll();
    },
  };
}
