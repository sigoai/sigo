import {
  FilesClientError,
  filesDiffFilePrefixKey,
  filesDiffRootPrefixKey,
  filesEnvironmentKey,
  filesReadFilePrefixKey,
  filesReadRootPrefixKey,
  type FilesOpenFileRootReply,
} from "@sigo/files/client";
import { isSensitiveFilePath, type FilesWatchEvent } from "@sigo/files/contract";
import { useFilesChannelState } from "@sigo/files/headless";
import { useStore } from "@sigo/state/react";
import { queryOptions, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";

import type { FileReference } from "../peek/peek-slot.tsx";
import type { EnvironmentFiles } from "./environment-files.ts";

// Reads of files on a computer, kept current by the watch of their folder. The query cache is memory
// only, and a file that may hold a secret leaves it as soon as nothing shows it.

const KEPT_MS = 60_000;
/** A shorter break of the connection is not worth a word. */
const OFFLINE_AFTER_MS = 3_000;

/** Asking again does not help with an answer about the file itself. */
const PASSING: ReadonlySet<string> = new Set(["disconnected", "timeout", "unavailable"]);

const reads = {
  networkMode: "always",
  staleTime: Number.POSITIVE_INFINITY,
  structuralSharing: false,
  retry: (count: number, error: Error) =>
    count < 2 && error instanceof FilesClientError && PASSING.has(error.code),
} as const;

const keptFor = (path: string) => (isSensitiveFilePath(path) ? 0 : KEPT_MS);

const rootKey = (files: EnvironmentFiles, { environmentId, coreId, path }: FileReference) =>
  filesEnvironmentKey(files.key, "root" as const, environmentId, coreId, path);

/** The folder that Files opens for a file, and the file's place in it. */
export const fileRootQuery = (files: EnvironmentFiles, reference: FileReference) =>
  queryOptions({
    ...reads,
    queryKey: rootKey(files, reference),
    queryFn: ({ signal }): Promise<FilesOpenFileRootReply> => {
      const { environmentId, coreId, path } = reference;
      if (!files.client.openRootForFile) throw new Error("Files cannot open a file by its path.");
      return files.client.openRootForFile(
        { environmentId, coreId, path },
        { priority: "peek", signal },
      );
    },
  });

/** A surface that already shows the folder of a file spares the question for it, also for a deleted one. */
export function rememberFileRoot(
  queryClient: QueryClient,
  files: EnvironmentFiles,
  reference: FileReference,
  reply: FilesOpenFileRootReply,
): void {
  queryClient.setQueryData(fileRootQuery(files, reference).queryKey, reply);
}

export const fileReadQuery = (files: EnvironmentFiles, root: string, path: string) =>
  queryOptions({
    ...reads,
    gcTime: keptFor(path),
    queryKey: filesReadFilePrefixKey(files.key, root, path),
    queryFn: ({ signal }) => files.client.readFile(root, path, { priority: "peek", signal }),
  });

export const fileDiffQuery = (files: EnvironmentFiles, root: string, path: string) =>
  queryOptions({
    ...reads,
    gcTime: keptFor(path),
    queryKey: filesDiffFilePrefixKey(files.key, root, path),
    queryFn: ({ signal }) => files.client.readDiff(root, path, { priority: "peek", signal }),
  });

export const failureCode = (error: unknown): string | undefined =>
  error instanceof FilesClientError ? error.code : undefined;

const subscribeVisible = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};
const isVisible = () => document.visibilityState !== "hidden";
const visibility = {
  subscribe: subscribeVisible,
  getState: isVisible,
  getInitialState: isVisible,
};

/** Nothing is watched for a page that nobody sees. */
export const usePageVisible = (): boolean => useStore(visibility, (visible) => visible);

/** Reads again what a watch event names; the old content shows until the new one is here. */
export function refreshChanged(
  queryClient: QueryClient,
  files: EnvironmentFiles,
  root: string,
  event: Pick<FilesWatchEvent, "files" | "overflow" | "gitMetaChanged">,
): void {
  const refresh = (queryKey: readonly unknown[]) =>
    void queryClient.invalidateQueries({ queryKey });
  // A commit changes no file, but every diff, and whether a file has one.
  if (event.overflow || event.gitMetaChanged) {
    refresh(filesReadRootPrefixKey(files.key, root));
    refresh(filesDiffRootPrefixKey(files.key, root));
    return;
  }
  for (const { path } of event.files) {
    refresh(filesReadFilePrefixKey(files.key, root, path));
    refresh(filesDiffFilePrefixKey(files.key, root, path));
  }
}

/** Keeps the reads of a folder current while mounted, and says when its computer is out of reach. */
export function useLiveRoot(
  files: EnvironmentFiles,
  root: string | undefined,
  /** The computer no longer knows the folder: open it again. */
  onLost: () => void,
): { readonly offline: boolean } {
  const queryClient = useQueryClient();
  const visible = usePageVisible();
  const lost = useEffectEvent(onLost);
  useEffect(() => {
    if (!root || !visible) return;
    const began = Date.now();
    const stopped = new AbortController();
    const everything = { files: [], overflow: true, gitMetaChanged: true };
    const refresh = (event: Parameters<typeof refreshChanged>[3]) => {
      if (!stopped.signal.aborted) refreshChanged(queryClient, files, root, event);
    };
    const end = () => {
      if (!stopped.signal.aborted) lost();
    };
    files.client
      .watchRoot(root, refresh, {
        signal: stopped.signal,
        onReconnect: () => refresh(everything),
        onEnd: end,
      })
      .then(() => {
        if (stopped.signal.aborted) return;
        // What was read before the watch began may have changed since.
        for (const queryKey of [
          filesReadRootPrefixKey(files.key, root),
          filesDiffRootPrefixKey(files.key, root),
        ])
          void queryClient.invalidateQueries({
            queryKey,
            predicate: ({ state }) => state.dataUpdatedAt > 0 && state.dataUpdatedAt < began,
          });
      })
      .catch((error: unknown) => {
        // A folder that cannot be watched still shows what was read.
        if (failureCode(error) === "root_not_found") end();
      });
    return () => stopped.abort();
  }, [files, root, visible, queryClient]);
  return { offline: useRootOffline(files, root, visible) };
}

/** Whether the watch of a folder has been without its computer for a while. */
export function useRootOffline(
  files: EnvironmentFiles,
  root: string | undefined,
  visible: boolean,
) {
  const live = useFilesChannelState(
    files.client,
    (state) =>
      root !== undefined && (files.client.isWatchingRoot?.(root) ?? state.status === "open"),
  );
  const [offline, setOffline] = useState(false);
  const waiting = root !== undefined && visible && !live;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setOffline(true), OFFLINE_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setOffline(false);
    };
  }, [waiting]);
  return offline;
}
