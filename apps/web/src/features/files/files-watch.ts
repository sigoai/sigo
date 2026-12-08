import {
  filesDiffFilePrefixKey,
  filesDiffRootPrefixKey,
  filesReadFilePrefixKey,
  filesReadRootPrefixKey,
} from "@sigo/files/client";
import type { FilesWatchEvent } from "@sigo/files/contract";
import type { QueryClient } from "@tanstack/react-query";

import { markFileGoneInCache } from "./file-read-query.ts";

export {
  publishFilesWatchEvent,
  subscribeFilePathChanged,
  subscribeFilesWatchEvents,
  type FilePathChangedListener,
  type FilesWatchEventListener,
} from "./files-watch-bus.ts";

// Web live-watch query invalidation for Files rail, open Peek, File panes, and Changes (ADR-0038, SIGO-423).
// Invalidates the canonical `@sigo/files/client` query keys and marks deleted cached files as `gone` in one place.

export function filesChangesQueryKey(environmentId: string, rootHandle: string): readonly string[] {
  return ["files", "changes", environmentId, rootHandle];
}

/** Invalidate affected file-content, diff, and working-tree change queries on a watch event. */
export function invalidateFilesQueriesOnWatchEvent(
  queryClient: QueryClient,
  environmentId: string,
  event: FilesWatchEvent,
): void {
  if (event.overflow) {
    void queryClient.invalidateQueries({
      queryKey: filesReadRootPrefixKey(environmentId, event.root),
    });
    void queryClient.invalidateQueries({
      queryKey: filesDiffRootPrefixKey(environmentId, event.root),
    });
  } else {
    for (const change of event.files) {
      if (change.kind === "delete") {
        markFileGoneInCache(queryClient, environmentId, event.root, change.path);
      } else {
        void queryClient.invalidateQueries({
          queryKey: filesReadFilePrefixKey(environmentId, event.root, change.path),
        });
      }
      void queryClient.invalidateQueries({
        queryKey: filesDiffFilePrefixKey(environmentId, event.root, change.path),
      });
    }
    if (event.gitMetaChanged) {
      void queryClient.invalidateQueries({
        queryKey: filesDiffRootPrefixKey(environmentId, event.root),
      });
    }
  }
  if (event.changesChanged) {
    void queryClient.invalidateQueries({
      queryKey: filesChangesQueryKey(environmentId, event.root),
    });
  }
}
