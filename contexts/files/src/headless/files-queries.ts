import type { QueryClient } from "@tanstack/react-query";

import {
  filesDirectoryQueryKey,
  type FilesChannelClient,
  type FilesDirListReply,
} from "../client.ts";

export interface FilesQueryOptions {
  readonly environmentKey?: string | undefined;
  readonly queryClient?: QueryClient | undefined;
}

export async function fetchFilesDirectory(
  queryClient: QueryClient | undefined,
  environmentKey: string | undefined,
  client: FilesChannelClient,
  root: string,
  path: string,
  signal: AbortSignal,
  refresh = false,
): Promise<FilesDirListReply> {
  if (!queryClient || environmentKey === undefined) {
    return client.listDir(root, path, { priority: "pane", signal });
  }
  const queryKey = filesDirectoryQueryKey(environmentKey, root, path);
  if (refresh) {
    await queryClient.cancelQueries({ queryKey, exact: true });
    signal.throwIfAborted();
  }
  return queryClient.fetchQuery({
    queryKey,
    staleTime: refresh ? 0 : 30_000,
    networkMode: "always",
    retry: false,
    queryFn: (context) =>
      client.listDir(root, path, {
        priority: "pane",
        signal: AbortSignal.any([signal, context.signal]),
      }),
  });
}

export function invalidateFileReads(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  before?: number,
): void {
  // A first read has no cached value, so invalidation alone would reuse its
  // in-flight request and let that older answer clear the invalidation.
  void queryClient.cancelQueries({
    queryKey,
    fetchStatus: "fetching",
    predicate: ({ state }) => state.data === undefined,
  });
  void queryClient.invalidateQueries({
    queryKey,
    predicate: ({ state }) => before === undefined || state.dataUpdatedAt < before,
  });
}
