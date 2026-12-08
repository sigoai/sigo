import { useEffect } from "react";

import {
  FilesClientError,
  filesSearchQueryKey,
  type FilesChannelClient,
  type FilesSearchReply,
  type FilesTreeModel,
} from "../client.ts";
import { FILES_SEARCH_DEBOUNCE_MS } from "../contract.ts";
import type { FilesQueryOptions } from "./files-queries.ts";
import { useFilesTreeState } from "./files-selectors.ts";

// React-DOM/RN-free hook coordinating debounced, cancellable repository-wide path search
// for the active Files root (ADR-0038, ADR-0039, SIGO-425).

export interface UseFilesSearchOptions extends FilesQueryOptions {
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
    queryClient,
    environmentKey,
  } = options;
  const trimmedQuery = useFilesTreeState(model, (state) =>
    state.filterOpen ? state.filterQuery.trim() : "",
  );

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

      const search = (signal: AbortSignal): Promise<FilesSearchReply> =>
        client.search(rootHandle, trimmedQuery, {
          priority: "pane",
          signal,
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
        });
      const result =
        queryClient && environmentKey !== undefined
          ? queryClient.fetchQuery({
              queryKey: filesSearchQueryKey(environmentKey, rootHandle, trimmedQuery, limit),
              retry: false,
              staleTime: 30_000,
              queryFn: ({ signal }) => search(AbortSignal.any([signal, controller.signal])),
            })
          : search(controller.signal);
      void result
        .then((reply) => {
          // An already-cached result has no streamed chunks.
          if (!controller.signal.aborted && firstChunk)
            model.setFilterResult(rootKey, trimmedQuery, reply);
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
    queryClient,
    environmentKey,
  ]);
}
