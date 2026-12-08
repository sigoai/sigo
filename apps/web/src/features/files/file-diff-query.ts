import {
  FilesClientError,
  filesEnvironmentKey,
  filesDiffAllKey,
  filesDiffFilePrefixKey,
  filesDiffQueryKey,
  filesDiffRootPrefixKey,
  type FilesChannelClient,
  type FilesFileDiffReply,
} from "@sigo/files/client";
import { isSensitiveFilePath, type FilesOperationPriority } from "@sigo/files/contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { subscribeFilesWatchEvents } from "./files-watch-bus.ts";

// Memory-only TanStack Query hook for `file.diff` relative to HEAD (ADR-0038, ADR-0039, SIGO-428):
// - Reusable across FilePeek, FilePane (SIGO-432), and Changes view.
// - Non-sensitive diffs live in TanStack Query memory cache keyed by (environmentKey, rootHandle, path, revision).
// - Sensitive files (`.env*`, `*.pem`, `*.key`, etc.) use ephemeral component state and are NEVER stored in QueryClient.

export { filesDiffAllKey, filesDiffFilePrefixKey, filesDiffQueryKey, filesDiffRootPrefixKey };

export type FileDiffViewState =
  | {
      readonly status: "idle";
      readonly diff: undefined;
      readonly error: undefined;
    }
  | {
      readonly status: "loading";
      readonly diff: undefined;
      readonly error: undefined;
    }
  | {
      readonly status: "ready";
      readonly diff: FilesFileDiffReply;
      readonly error: undefined;
    }
  | {
      readonly status: "error";
      readonly diff: undefined;
      readonly error: { readonly code: string; readonly message: string };
    };

export interface UseFileDiffOptions {
  readonly enabled: boolean;
  readonly client: FilesChannelClient | undefined;
  readonly environmentKey: string;
  readonly rootHandle: string;
  readonly path: string;
  readonly revision: number;
  readonly priority?: FilesOperationPriority | undefined;
}

interface SensitiveDiffState {
  readonly key: string;
  readonly status: "loading" | "ready" | "error";
  readonly diff?: FilesFileDiffReply | undefined;
  readonly error?: { readonly code: string; readonly message: string } | undefined;
}

/**
 * Fetch and cache a server-parsed unified diff relative to HEAD (`file.diff`).
 * Cancels in-flight requests cleanly on path switch, view toggle, or unmount.
 */
export function useFileDiff(options: UseFileDiffOptions): FileDiffViewState {
  const {
    enabled,
    client,
    environmentKey,
    rootHandle,
    path,
    revision,
    priority = "peek",
  } = options;
  const sensitive = isSensitiveFilePath(path);
  const canRun = enabled && Boolean(client) && rootHandle.length > 0 && path.length > 0;
  const requestKey = `${environmentKey}\0${rootHandle}\0${path}\0${revision}`;

  // Ephemeral in-component state for sensitive files (NEVER persisted or stored in QueryClient).
  const [sensitiveState, setSensitiveState] = useState<SensitiveDiffState | null>(null);

  useEffect(() => {
    if (!canRun || !client || !sensitive) return;
    let disposed = false;
    let activeController: AbortController | undefined;

    const load = (): void => {
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;

      void client
        .readDiff(rootHandle, path, { priority, signal: controller.signal })
        .then((diff) => {
          if (disposed || controller.signal.aborted) return;
          setSensitiveState({ key: requestKey, status: "ready", diff });
        })
        .catch((error: unknown) => {
          if (disposed || controller.signal.aborted) return;
          if (error instanceof FilesClientError && error.code === "cancelled") return;
          const code = error instanceof FilesClientError ? error.code : "unavailable";
          const message =
            error instanceof FilesClientError ? error.message : "Could not load diff.";
          setSensitiveState({ key: requestKey, status: "error", error: { code, message } });
        });
    };

    load();
    const unsubscribe = subscribeFilesWatchEvents(environmentKey, rootHandle, (event) => {
      if (disposed) return;
      if (
        event.overflow ||
        event.gitMetaChanged ||
        event.files.some((item) => item.path === path)
      ) {
        load();
      }
    });

    return () => {
      disposed = true;
      unsubscribe();
      activeController?.abort();
    };
  }, [canRun, client, sensitive, environmentKey, rootHandle, path, priority, requestKey]);

  const queryKey = sensitive
    ? filesEnvironmentKey(environmentKey, "ephemeral-diff" as const)
    : filesDiffQueryKey(environmentKey, rootHandle, path, revision);

  const query = useQuery<FilesFileDiffReply, FilesClientError>({
    queryKey,
    enabled: canRun && !sensitive,
    staleTime: () => (client?.isWatchingRoot?.(rootHandle) ? Infinity : 30_000),
    gcTime: sensitive ? 0 : 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: () => !client?.isWatchingRoot?.(rootHandle),
    refetchOnReconnect: () => !client?.isWatchingRoot?.(rootHandle),
    queryFn: async ({ signal }) => {
      if (!client) {
        throw new FilesClientError("disconnected", "Files channel is not connected.");
      }
      const reply = await client.readDiff(rootHandle, path, { priority, signal });
      if (reply.meta.sensitive) {
        throw new FilesClientError(
          "sensitive_prefetch_denied",
          "This file requires an uncached diff.",
        );
      }
      return reply;
    },
  });

  if (!enabled) {
    return { status: "idle", diff: undefined, error: undefined };
  }

  if (sensitive) {
    if (
      !sensitiveState ||
      sensitiveState.key !== requestKey ||
      sensitiveState.status === "loading"
    ) {
      return { status: "loading", diff: undefined, error: undefined };
    }
    if (sensitiveState.status === "ready" && sensitiveState.diff) {
      return { status: "ready", diff: sensitiveState.diff, error: undefined };
    }
    return {
      status: "error",
      diff: undefined,
      error: sensitiveState.error ?? { code: "unavailable", message: "Could not load diff." },
    };
  }

  if (query.data) {
    return { status: "ready", diff: query.data, error: undefined };
  }

  if (query.isError) {
    const code = query.error instanceof FilesClientError ? query.error.code : "unavailable";
    const message =
      query.error instanceof FilesClientError ? query.error.message : "Could not load diff.";
    return { status: "error", diff: undefined, error: { code, message } };
  }

  return { status: "loading", diff: undefined, error: undefined };
}
