import { useEffect, useRef } from "react";

import { FilesClientError, type FilesChannelClient, type FilesTreeModel } from "../client.ts";
import type { FilesWatchEvent } from "../contract.ts";
import { fetchFilesDirectory, type FilesQueryOptions } from "./files-queries.ts";

// Headless React hook subscribing to live `watch` notices for the active Files root (ADR-0038, SIGO-423):
// - Refetches ONLY already-loaded directories affected by `watch.event` (never unloaded directories).
// - Updates tree entries in-place without flashing skeletons.
// - Updates root branch metadata on `git checkout` and forwards raw events to `onWatchEvent`
//   so client shells can refresh open Peek / File panes and working-tree changes.

export interface UseFilesWatchOptions extends FilesQueryOptions {
  /** Whether live watching is active (e.g. rail open and local root). */
  readonly enabled: boolean;
  readonly client: FilesChannelClient | undefined;
  readonly model: FilesTreeModel;
  readonly rootKey: string | null;
  readonly rootHandle: string | undefined;
  readonly refreshToken?: number | undefined;
  /** Optional callback fired for every coalesced watch event (for open Peek/File panes and change-set refresh). */
  readonly onWatchEvent?: ((event: FilesWatchEvent) => void) | undefined;
  /** The computer no longer knows the root: open it again. */
  readonly onEnd?: (() => void) | undefined;
}

export function useFilesWatch(options: UseFilesWatchOptions): void {
  const {
    enabled,
    client,
    model,
    rootKey,
    rootHandle,
    refreshToken = 0,
    onWatchEvent,
    onEnd,
    queryClient,
    environmentKey,
  } = options;
  const onWatchEventRef = useRef(onWatchEvent);
  const onEndRef = useRef(onEnd);

  useEffect(() => {
    onWatchEventRef.current = onWatchEvent;
    onEndRef.current = onEnd;
  }, [onWatchEvent, onEnd]);

  useEffect(() => {
    if (!enabled || !client || !rootKey || !rootHandle) return;

    const watchController = new AbortController();
    const dirRefreshControllers = new Map<string, AbortController>();
    let unsubscribe: (() => void) | undefined;
    let disposed = false;

    const refreshDirectory = (dirPath: string): void => {
      dirRefreshControllers.get(dirPath)?.abort();
      const refreshController = new AbortController();
      dirRefreshControllers.set(dirPath, refreshController);

      void fetchFilesDirectory(
        queryClient,
        environmentKey,
        client,
        rootHandle,
        dirPath,
        refreshController.signal,
        true,
      )
        .then((reply) => {
          if (disposed || refreshController.signal.aborted) return;
          dirRefreshControllers.delete(dirPath);
          model.setDirLoaded(rootKey, dirPath, reply.entries, reply.truncated);
        })
        .catch((error: unknown) => {
          if (dirRefreshControllers.get(dirPath) === refreshController) {
            dirRefreshControllers.delete(dirPath);
          }
          if (disposed || refreshController.signal.aborted) return;
          if (error instanceof FilesClientError && error.code === "not_found" && dirPath !== "") {
            model.evictDir(rootKey, dirPath);
          }
        });
    };

    const handleEvent = (event: FilesWatchEvent): void => {
      if (disposed) return;
      if (event.branch !== undefined) {
        model.updateRootBranch(rootKey, event.branch);
      }
      if (event.agentWrites !== undefined) {
        model.setRootAgentWrites(rootKey, event.agentWrites);
      }
      const affectedDirs = model.getAffectedLoadedDirs(rootKey, event.dirs, event.overflow);
      for (const dirPath of affectedDirs) {
        refreshDirectory(dirPath);
      }
      onWatchEventRef.current?.(event);
    };

    void client
      .watchRoot(rootHandle, handleEvent, {
        signal: watchController.signal,
        onEnd: () => onEndRef.current?.(),
        onReconnect: () =>
          handleEvent({
            root: rootHandle,
            seq: 0,
            dirs: [],
            files: [],
            gitMetaChanged: true,
            changesChanged: true,
            overflow: true,
            agentWrites: [],
          }),
      })
      .then((stop) => {
        if (disposed || watchController.signal.aborted) {
          stop();
          return;
        }
        unsubscribe = stop;
      })
      .catch((error: unknown) => {
        // Remote machines without a watch fall back to manual reads.
        if (!disposed && error instanceof FilesClientError && error.code === "root_not_found")
          onEndRef.current?.();
      });

    return () => {
      disposed = true;
      watchController.abort();
      unsubscribe?.();
      unsubscribe = undefined;
      model.setRootAgentWrites(rootKey, []);
      for (const controller of dirRefreshControllers.values()) {
        controller.abort();
      }
      dirRefreshControllers.clear();
    };
  }, [enabled, client, model, rootKey, rootHandle, refreshToken, queryClient, environmentKey]);
}
