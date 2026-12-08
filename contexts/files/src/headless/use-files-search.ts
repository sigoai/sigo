import { useEffect } from "react";

import { FilesClientError, type FilesChannelClient, type FilesTreeModel } from "../client.ts";
import { FILES_SEARCH_DEBOUNCE_MS } from "../contract.ts";
import { useFilesTreeSnapshot } from "./index.ts";

// React-DOM/RN-free hook coordinating debounced, cancellable repository-wide path search
// for the active Files root (ADR-0038, ADR-0039, SIGO-425).

export interface UseFilesSearchOptions {
  /** Whether the Files rail / search host is currently open and able to query. */
  readonly enabled: boolean;
  readonly client: FilesChannelClient | undefined;
  readonly model: FilesTreeModel;
  readonly rootKey: string | null;
  readonly rootHandle: string | undefined;
  /** Client-side debounce delay in milliseconds (defaults to `FILES_SEARCH_DEBOUNCE_MS`). */
  readonly debounceMs?: number | undefined;
  /** Optional cap override (clamped server-side to 2,000). */
  readonly limit?: number | undefined;
  /** Increment when watch events invalidate indexed paths while filter is open to re-query live. */
  readonly refreshVersion?: number | undefined;
}

export function useFilesSearch(options: UseFilesSearchOptions): void {
  const {
    enabled,
    client,
    model,
    rootKey,
    rootHandle,
    debounceMs = FILES_SEARCH_DEBOUNCE_MS,
    limit,
    refreshVersion = 0,
  } = options;
  const snapshot = useFilesTreeSnapshot(model);
  const trimmedQuery = snapshot.filterOpen ? snapshot.filterQuery.trim() : "";

  useEffect(() => {
    if (!enabled || !client || !rootKey || !rootHandle || trimmedQuery.length === 0) {
      return;
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const run = () => {
      if (controller.signal.aborted) return;
      model.setFilterLoading(rootKey, trimmedQuery);
      let firstChunk = true;

      void client
        .search(rootHandle, trimmedQuery, {
          priority: "pane",
          signal: controller.signal,
          ...(limit !== undefined && { limit }),
          onChunk: (chunk) => {
            if (controller.signal.aborted) return;
            model.appendFilterChunk(rootKey, trimmedQuery, {
              entries: chunk.entries,
              totalMatches: chunk.totalMatches,
              truncated: chunk.truncated,
              reset: firstChunk,
              done: chunk.done,
            });
            firstChunk = false;
          },
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          if (error instanceof FilesClientError && error.code === "cancelled") return;
          const message =
            error instanceof FilesClientError ? error.message : "Could not search files.";
          model.setFilterError(rootKey, trimmedQuery, message);
        });
    };

    if (debounceMs <= 0) {
      run();
    } else {
      timer = setTimeout(run, debounceMs);
    }

    return () => {
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
    };
  }, [
    enabled,
    client,
    model,
    rootKey,
    rootHandle,
    trimmedQuery,
    debounceMs,
    limit,
    refreshVersion,
  ]);
}
