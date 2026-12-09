import {
  filesChangesQueryKey,
  filesDiffFilePrefixKey,
  filesEnvironmentKey,
  filesSearchRootPrefixKey,
  filesDiffRootPrefixKey,
  filesReadFilePrefixKey,
  filesReadRootPrefixKey,
} from "@sigo/files/client";
import type { FilesWatchEvent } from "@sigo/files/contract";
import type { QueryClient } from "@tanstack/react-query";

import { markFileGoneInCache } from "./file-read-query.ts";
import { publishFilesWatchEvent } from "./files-watch-bus.ts";

export {
  publishFilesWatchEvent,
  subscribeFilePathChanged,
  subscribeFilesWatchEvents,
  type FilePathChangedListener,
  type FilesWatchEventListener,
} from "./files-watch-bus.ts";

// Web live-watch query invalidation for Files rail, open Peek, File panes, and Changes (ADR-0038, SIGO-423).
// Invalidates the canonical `@sigo/files/client` query keys and marks deleted cached files as `gone` in one place.

export { filesChangesQueryKey };

/** Invalidate affected file-content, diff, and working-tree change queries on a watch event. */
export function invalidateFilesQueriesOnWatchEvent(
  queryClient: QueryClient,
  environmentKey: string,
  event: FilesWatchEvent,
): void {
  if (event.overflow) {
    void queryClient.invalidateQueries({
      queryKey: filesReadRootPrefixKey(environmentKey, event.root),
    });
    void queryClient.invalidateQueries({
      queryKey: filesDiffRootPrefixKey(environmentKey, event.root),
    });
  } else {
    for (const change of event.files) {
      if (change.kind === "delete") {
        markFileGoneInCache(queryClient, environmentKey, event.root, change.path);
      } else {
        void queryClient.invalidateQueries({
          queryKey: filesReadFilePrefixKey(environmentKey, event.root, change.path),
        });
      }
      void queryClient.invalidateQueries({
        queryKey: filesDiffFilePrefixKey(environmentKey, event.root, change.path),
      });
    }
    if (event.gitMetaChanged) {
      void queryClient.invalidateQueries({
        queryKey: filesDiffRootPrefixKey(environmentKey, event.root),
      });
    }
  }
  const previewRootKey = filesEnvironmentKey(environmentKey, "read-preview", event.root);
  if (event.overflow) {
    queryClient.removeQueries({ queryKey: previewRootKey });
  } else {
    for (const { path } of event.files) {
      queryClient.removeQueries({ queryKey: [...previewRootKey, path] });
    }
  }
  if (
    event.overflow ||
    event.gitMetaChanged ||
    event.files.some(({ kind }) => kind === "create" || kind === "delete")
  ) {
    void queryClient.invalidateQueries({
      queryKey: filesSearchRootPrefixKey(environmentKey, event.root),
    });
  }
  if (event.changesChanged || event.overflow) {
    void queryClient.invalidateQueries({
      queryKey: filesChangesQueryKey(environmentKey, event.root),
    });
  }
}

/** Catch up open files after the server acknowledges a watch that was interrupted. */
export function refreshFilesAfterWatchReconnect(
  queryClient: QueryClient,
  environmentKey: string,
  root: string,
): void {
  const gap = {
    root,
    seq: 0,
    dirs: [],
    files: [],
    gitMetaChanged: true,
    changesChanged: true,
    overflow: true,
  } satisfies FilesWatchEvent;
  invalidateFilesQueriesOnWatchEvent(queryClient, environmentKey, gap);
  publishFilesWatchEvent(environmentKey, gap);
}
