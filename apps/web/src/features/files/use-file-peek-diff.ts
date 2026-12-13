import type { FilesChannelClient } from "@sigo/files/client";

import { useFileDiff } from "./file-diff-query.ts";
import type { FileReadViewState } from "./file-read-query.ts";

/** Fetch `file.diff` only while the Diff tab is active and the file can render as text. */
export function useFilePeekDiff({
  activeViewMode,
  client,
  environmentKey,
  rootHandle,
  path,
  revision,
  readState,
  changeEntryBinary,
}: {
  readonly activeViewMode: "file" | "diff";
  readonly client: FilesChannelClient | undefined;
  readonly environmentKey: string;
  readonly rootHandle: string;
  readonly path: string;
  readonly revision: number;
  readonly readState: FileReadViewState;
  readonly changeEntryBinary: boolean | undefined;
}) {
  const shouldFetchDiff =
    activeViewMode === "diff" &&
    !changeEntryBinary &&
    readState.meta?.kind !== "binary" &&
    readState.meta?.kind !== "image" &&
    !readState.meta?.truncated;

  return useFileDiff({
    enabled: shouldFetchDiff,
    client,
    environmentKey,
    rootHandle,
    path,
    revision,
    priority: "peek",
  });
}
