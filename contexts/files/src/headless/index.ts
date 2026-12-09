import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useRef } from "react";

import {
  FilesClientError,
  type FilesChannelClient,
  type FilesRootDisplayMeta,
  type FilesTreeModel,
  type FilesTreeStoreState,
} from "../client.ts";
import { fetchFilesDirectory, type FilesQueryOptions } from "./files-queries.ts";
import { useFilesTreeState, useShallow } from "./files-selectors.ts";

// React hooks shared by Web, Desktop, and Mobile (ADR-0039, SIGO-420):
// zero JSX, zero DOM, and zero React Native imports.

export {
  useFilesChannelState,
  useFilesTreeRow,
  useFilesTreeSnapshot,
  useFilesTreeState,
  useShallow,
} from "./files-selectors.ts";

export interface UseFilesDirectoryLoaderOptions extends FilesQueryOptions {
  /** Whether the Files rail / tree is currently active (open). */
  readonly enabled: boolean;
  readonly accessSignal?: AbortSignal | undefined;
  readonly client: FilesChannelClient | undefined;
  readonly model: FilesTreeModel;
  /** Focused terminal reference to follow when unpinned. */
  readonly rootNamespace?: string | undefined;
  readonly focusedTerminal: TerminalReference | undefined;
  /** Display metadata for the focused terminal's computer (computerName shown only for remote computers). */
  readonly displayMeta?: FilesRootDisplayMeta | undefined;
  /** When true, pause live root/directory fetches so the last known offline tree stays intact. */
  readonly offline?: boolean | undefined;
  /** Incrementing token triggered on reconnect to re-open the root and refresh loaded directories in-place. */
  readonly refreshToken?: number | undefined;
}

/**
 * Coordinates opening the focused terminal's Files root and lazily listing expanded directories.
 * Cancels superseded in-flight requests cleanly when focus changes, folders collapse, or the rail closes.
 */
export function useFilesDirectoryLoader(options: UseFilesDirectoryLoaderOptions): void {
  const {
    enabled,
    accessSignal,
    client,
    model,
    focusedTerminal,
    displayMeta,
    offline = false,
    refreshToken = 0,
    queryClient,
    environmentKey,
    rootNamespace = focusedTerminal?.environmentId,
  } = options;
  const { activeRootKey, activeHandle, changedOnly, expandedPaths } = useFilesTreeState(
    model,
    useShallow((state: FilesTreeStoreState) => ({
      activeRootKey: state.activeRootKey,
      activeHandle: state.activeRoot?.handle,
      changedOnly: state.changedOnly,
      expandedPaths: state.expandedPaths,
    })),
  );
  const inFlightDirs = useRef<Map<string, AbortController>>(new Map());
  const lastRefreshToken = useRef(refreshToken);
  const lastTerminalKey = useRef<string | null>(null);

  const envId = focusedTerminal?.environmentId;
  const coreId = focusedTerminal?.coreId;
  const address = focusedTerminal?.address;
  const computerName = displayMeta?.computerName;
  const isRemoteComputer = displayMeta?.isRemoteComputer;

  // Effect 1: Open the focused terminal's root when enabled, online, and unpinned (or no root yet).
  useEffect(() => {
    if (
      !enabled ||
      accessSignal?.aborted ||
      !client ||
      !envId ||
      !rootNamespace ||
      !coreId ||
      !address ||
      offline
    )
      return;
    const reference: TerminalReference = { environmentId: envId, coreId, address };
    const terminalKey = `${rootNamespace}:${coreId}:${address}`;
    const controller = new AbortController();
    const signal = accessSignal
      ? AbortSignal.any([accessSignal, controller.signal])
      : controller.signal;
    const isReconnectRefresh = lastRefreshToken.current !== refreshToken;
    const sameTerminal =
      lastTerminalKey.current === terminalKey || lastTerminalKey.current === null;
    lastRefreshToken.current = refreshToken;
    lastTerminalKey.current = terminalKey;

    const currentSnapshot = model.getSnapshot();
    const envPrefix = `${rootNamespace}:`;
    const previousRootKey =
      currentSnapshot.activeRootKey && currentSnapshot.activeRootKey.startsWith(envPrefix)
        ? currentSnapshot.activeRootKey
        : null;
    const previousRoot = currentSnapshot.activeRoot;
    const hasLoadedPrevious =
      previousRootKey !== null && model.getLoadedDirs(previousRootKey).length > 0;
    const preserveSameRootOnReconnect =
      (isReconnectRefresh || hasLoadedPrevious) && sameTerminal && previousRoot !== null;

    if (!preserveSameRootOnReconnect) {
      const pendingKey = `pending:${rootNamespace}:${coreId}:${address}`;
      model.setRootPending(pendingKey, { computerName, isRemoteComputer });
    }

    void client
      .openRoot(reference, { priority: "pane", signal })
      .then((root) => {
        if (signal.aborted) return;
        const rootKey = `${rootNamespace}:${root.handle}`;
        const canPreserve =
          preserveSameRootOnReconnect &&
          previousRootKey !== null &&
          previousRootKey !== rootKey &&
          previousRoot?.name === root.name &&
          previousRoot?.kind === root.kind;
        model.setFocusedRoot(
          rootKey,
          root,
          { computerName, isRemoteComputer },
          canPreserve ? { preserveFromRootKey: previousRootKey } : undefined,
        );

        // On reconnect (or when reconciling a hydrated offline snapshot), refresh all currently
        // loaded/expanded directories in-place without flashing loading skeletons.
        if (isReconnectRefresh || canPreserve) {
          const updated = model.getSnapshot();
          const dirsToRefresh = Array.from(
            new Set(["", ...model.getLoadedDirs(rootKey), ...updated.expandedPaths]),
          );
          for (const dirPath of dirsToRefresh) {
            void fetchFilesDirectory(
              queryClient,
              environmentKey,
              client,
              root.handle,
              dirPath,
              signal,
              true,
            )
              .then((reply) => {
                if (signal.aborted) return;
                model.setDirLoaded(rootKey, dirPath, reply.entries, reply.truncated);
              })
              .catch((error: unknown) => {
                if (signal.aborted) return;
                if (
                  error instanceof FilesClientError &&
                  error.code === "not_found" &&
                  dirPath !== ""
                ) {
                  model.evictDir(rootKey, dirPath);
                }
              });
          }
        }
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (error instanceof FilesClientError && error.code === "cancelled") return;
        if (
          error instanceof FilesClientError &&
          (error.code === "disconnected" || error.code === "unavailable") &&
          model.getSnapshot().activeRoot !== null
        ) {
          return;
        }
        const message =
          error instanceof FilesClientError ? error.message : "Could not open folder.";
        model.setRootError(message);
      });

    return () => {
      controller.abort();
    };
  }, [
    enabled,
    accessSignal,
    client,
    model,
    envId,
    rootNamespace,
    coreId,
    address,
    computerName,
    isRemoteComputer,
    offline,
    refreshToken,
    queryClient,
    environmentKey,
  ]);

  // Effect 2: Lazily load the active root directory and any expanded subdirectories not yet loaded.
  // Skips listing while `changedOnly` or `offline` is active.
  useEffect(() => {
    const controllers = inFlightDirs.current;
    if (
      !enabled ||
      accessSignal?.aborted ||
      !client ||
      !activeRootKey ||
      !activeHandle ||
      changedOnly ||
      offline
    ) {
      for (const ac of controllers.values()) ac.abort();
      controllers.clear();
      return;
    }

    const wantedDirs = ["", ...expandedPaths];
    const wantedKeys = new Set(wantedDirs.map((dirPath) => `${activeRootKey}\0${dirPath}`));

    // Cancel any in-flight dir.list for collapsed dirs or a previous root.
    for (const [key, ac] of controllers) {
      if (!wantedKeys.has(key)) {
        ac.abort();
        controllers.delete(key);
      }
    }

    for (const dirPath of wantedDirs) {
      const state = model.getDirState(activeRootKey, dirPath);
      if (state && (state.status === "loaded" || state.status === "loading")) continue;
      const inflightKey = `${activeRootKey}\0${dirPath}`;
      if (controllers.has(inflightKey)) continue;

      const controller = new AbortController();
      const signal = accessSignal
        ? AbortSignal.any([accessSignal, controller.signal])
        : controller.signal;
      controllers.set(inflightKey, controller);
      model.markDirLoading(activeRootKey, dirPath);

      void fetchFilesDirectory(queryClient, environmentKey, client, activeHandle, dirPath, signal)
        .then((reply) => {
          if (signal.aborted) return;
          controllers.delete(inflightKey);
          model.setDirLoaded(activeRootKey, dirPath, reply.entries, reply.truncated);
        })
        .catch((error: unknown) => {
          controllers.delete(inflightKey);
          if (signal.aborted) return;
          if (error instanceof FilesClientError && error.code === "cancelled") return;
          if (
            error instanceof FilesClientError &&
            (error.code === "disconnected" || error.code === "unavailable")
          ) {
            return;
          }
          const message =
            error instanceof FilesClientError ? error.message : "Could not read folder.";
          model.setDirError(activeRootKey, dirPath, message);
        });
    }
  }, [
    enabled,
    accessSignal,
    client,
    model,
    activeRootKey,
    activeHandle,
    changedOnly,
    offline,
    expandedPaths,
    queryClient,
    environmentKey,
  ]);

  // Clean up all in-flight dir requests on unmount.
  useEffect(() => {
    const controllers = inFlightDirs.current;
    return () => {
      for (const ac of controllers.values()) ac.abort();
      controllers.clear();
    };
  }, []);
}

export { useFilesChanges, type UseFilesChangesOptions } from "./use-files-changes.ts";
export {
  useFilesOfflineSnapshot,
  type UseFilesOfflineSnapshotOptions,
  type UseFilesOfflineSnapshotResult,
} from "./use-files-offline-snapshot.ts";
export { useFilesSearch, type UseFilesSearchOptions } from "./use-files-search.ts";
export { useFilesWatch, type UseFilesWatchOptions } from "./use-files-watch.ts";
