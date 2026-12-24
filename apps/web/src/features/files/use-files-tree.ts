import type { FilesTreeModel } from "@sigo/files/client";
import {
  useFilesChanges,
  useFilesDirectoryLoader,
  useFilesSearch,
  useFilesTreeState,
  useFilesWatch,
  useShallow,
  type FilesFocusedRootTarget,
} from "@sigo/files/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import type { EnvironmentFiles } from "./environment-files.ts";
import { refreshChanged, usePageVisible, useRootOffline } from "./file-queries.ts";

/** Counts how often `value` changed. */
function useChangeCount(value: unknown): number {
  const [seen, setSeen] = useState({ value, count: 0 });
  if (seen.value === value) return seen.count;
  const next = { value, count: seen.count + 1 };
  setSeen(next);
  return next.count;
}

/**
 * Keeps the tree and the changes of the focused folder current. The computer watches nothing while
 * `enabled` is false or nobody sees the page. Returns the way to open the folder again after a failure.
 */
export function useFilesTree(
  files: EnvironmentFiles,
  tree: FilesTreeModel,
  {
    enabled: wanted,
    focusedRoot,
    cwd,
  }: {
    readonly enabled: boolean;
    readonly focusedRoot: FilesFocusedRootTarget;
    /** Where the focused terminal is now: the same terminal can move to another folder. */
    readonly cwd: string | undefined;
  },
): () => void {
  const { client, key } = files;
  const queryClient = useQueryClient();
  const visible = usePageVisible();
  const enabled = wanted && visible;
  const [reopened, setReopened] = useState(0);
  const [indexed, setIndexed] = useState(0);
  const moved = useChangeCount(cwd);
  const { rootKey, rootHandle } = useFilesTreeState(
    tree,
    useShallow(({ activeRootKey, activeRoot }) => ({
      rootKey: activeRootKey,
      rootHandle: activeRoot?.handle,
    })),
  );
  const offline = useRootOffline(files, enabled ? rootHandle : undefined, visible);
  useEffect(() => tree.setOffline(offline), [tree, offline]);
  const query = { queryClient, environmentKey: key };
  const root = { client, model: tree, rootKey, rootHandle, ...query };
  useFilesDirectoryLoader({
    enabled,
    client,
    model: tree,
    focusedRoot,
    offline,
    refreshToken: moved + reopened,
    ...query,
  });
  const refreshToken = reopened;
  useFilesWatch({
    ...root,
    enabled,
    refreshToken,
    onWatchEvent: (event) => {
      refreshChanged(queryClient, files, event.root, event);
      if (event.overflow || event.files.some(({ kind }) => kind !== "update"))
        setIndexed((version) => version + 1);
    },
    onEnd: () => setReopened((version) => version + 1),
  });
  useFilesChanges({ ...root, enabled, refreshToken });
  useFilesSearch({ ...root, enabled, refreshVersion: indexed });
  return () => setReopened((version) => version + 1);
}
