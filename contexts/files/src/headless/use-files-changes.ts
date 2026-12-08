import { useEffect, useRef } from "react";

import type { FilesChannelClient, FilesTreeModel } from "../client.ts";
import type { FilesChangesSnapshot } from "../contract.ts";

// Headless React hook subscribing to demand-driven working-tree changes for the active Files root (ADR-0038, SIGO-422):
// - Subscribes ONLY while enabled (e.g. rail open) so the server stops computing when all clients leave.
// - Pushes received snapshots into `FilesTreeModel` and forwards them to optional `onSnapshot`.

export interface UseFilesChangesOptions {
  /** Whether working-tree change observation is active (e.g. Files rail open and local root). */
  readonly enabled: boolean;
  readonly client: FilesChannelClient | undefined;
  readonly model: FilesTreeModel;
  readonly rootKey: string | null;
  readonly rootHandle: string | undefined;
  readonly refreshToken?: number | undefined;
  readonly onSnapshot?: ((snapshot: FilesChangesSnapshot) => void) | undefined;
}

export function useFilesChanges(options: UseFilesChangesOptions): void {
  const { enabled, client, model, rootKey, rootHandle, refreshToken = 0, onSnapshot } = options;
  const onSnapshotRef = useRef(onSnapshot);

  useEffect(() => {
    onSnapshotRef.current = onSnapshot;
  }, [onSnapshot]);

  useEffect(() => {
    if (!enabled || !client || !rootKey || !rootHandle) return;

    const controller = new AbortController();
    let unsubscribe: (() => void) | undefined;
    let disposed = false;

    void client
      .watchChanges(
        rootHandle,
        (snapshot) => {
          if (disposed) return;
          model.setRootChanges(rootKey, snapshot);
          onSnapshotRef.current?.(snapshot);
        },
        { signal: controller.signal },
      )
      .then((stop) => {
        if (disposed || controller.signal.aborted) {
          stop();
          return;
        }
        unsubscribe = stop;
      })
      .catch(() => {
        // Non-fatal: remote machines or closed channels omit live change markers without disrupting browsing.
      });

    return () => {
      disposed = true;
      controller.abort();
      unsubscribe?.();
      unsubscribe = undefined;
    };
  }, [enabled, client, model, rootKey, rootHandle, refreshToken]);
}
