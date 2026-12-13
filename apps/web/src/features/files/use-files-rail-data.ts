import {
  createFilesPrefetchController,
  type FilesChannelClient,
  type FilesPrefetchController,
  type FilesTreeModel,
} from "@sigo/files/client";
import { useFilesChanges, useFilesSearch, useFilesWatch } from "@sigo/files/headless";
import type { QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { filesDiffRootPrefixKey } from "./file-diff-query.ts";
import { prefetchFilePreview } from "./file-read-query.ts";
import type { FilesRailSnapshot } from "./files-rail-panels.tsx";
import {
  filesChangesQueryKey,
  invalidateFilesQueriesOnWatchEvent,
  publishFilesWatchEvent,
} from "./files-watch.ts";

interface UseFilesRailDataOptions {
  readonly open: boolean;
  readonly computerOffline: boolean;
  readonly isOffline: boolean;
  readonly queryClient: QueryClient;
  readonly environmentKey: string;
  readonly client: FilesChannelClient | undefined;
  readonly model: FilesTreeModel;
  readonly snapshot: FilesRailSnapshot;
  readonly refreshToken: number;
  readonly searchRefreshVersion: number;
  readonly onSearchRefresh: () => void;
}

/**
 * Files rail data subscriptions: directory watch, working-tree changes, and filter search.
 */
export function useFilesRailData({
  open,
  computerOffline,
  isOffline,
  queryClient,
  environmentKey,
  client,
  model,
  snapshot,
  refreshToken,
  searchRefreshVersion,
  onSearchRefresh,
}: UseFilesRailDataOptions) {
  useFilesWatch({
    queryClient,
    environmentKey,
    enabled: open && !computerOffline,
    client,
    model,
    rootKey: snapshot.activeRootKey,
    rootHandle: snapshot.activeRoot?.handle,
    refreshToken,
    onWatchEvent: (event) => {
      invalidateFilesQueriesOnWatchEvent(queryClient, environmentKey, event);
      if (
        model.getSnapshot().filterOpen &&
        (event.gitMetaChanged ||
          event.overflow ||
          event.files.some((f) => f.kind === "create" || f.kind === "delete"))
      ) {
        onSearchRefresh();
      }
      publishFilesWatchEvent(environmentKey, event);
    },
  });

  useFilesChanges({
    enabled: open && !computerOffline,
    client,
    model,
    rootKey: snapshot.activeRootKey,
    rootHandle: snapshot.activeRoot?.handle,
    refreshToken,
    onSnapshot: (changesSnapshot) => {
      queryClient.setQueryData(
        filesChangesQueryKey(environmentKey, changesSnapshot.root),
        changesSnapshot,
      );
      void queryClient.invalidateQueries({
        queryKey: filesDiffRootPrefixKey(environmentKey, changesSnapshot.root),
      });
    },
  });

  useFilesSearch({
    queryClient,
    environmentKey,
    enabled: open && !isOffline && !snapshot.activeRoot?.isRemoteMachine,
    client,
    model,
    rootKey: snapshot.activeRootKey,
    rootHandle: snapshot.activeRoot?.handle,
    refreshVersion: searchRefreshVersion,
  });
}

interface UseFilesRailPrefetchOptions {
  readonly open: boolean;
  readonly isOffline: boolean;
  readonly client: FilesChannelClient | undefined;
  readonly queryClient: QueryClient;
  readonly prefetchRef: { current: FilesPrefetchController | null };
}

/** Keep the hover prefetch controller alive only while the rail is open and online. */
export function useFilesRailPrefetch({
  open,
  isOffline,
  client,
  queryClient,
  prefetchRef,
}: UseFilesRailPrefetchOptions) {
  useEffect(() => {
    if (!open || !client || isOffline) {
      prefetchRef.current?.dispose();
      prefetchRef.current = null;
      return;
    }
    const controller = createFilesPrefetchController({
      onPrefetch: (target, windowBytes, signal) =>
        prefetchFilePreview(queryClient, client, target, windowBytes, signal),
    });
    prefetchRef.current = controller;
    return () => {
      controller.dispose();
      if (prefetchRef.current === controller) {
        prefetchRef.current = null;
      }
    };
  }, [open, client, isOffline, queryClient, prefetchRef]);
}
