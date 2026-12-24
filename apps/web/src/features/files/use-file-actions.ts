import type { FilesRootInfo } from "@sigo/files/contract";
import { useQueryClient } from "@tanstack/react-query";
import { use } from "react";

import { usePeek } from "../peek/peek-slot.tsx";
import { FilesRailContext } from "../shell/right-rail-context.ts";
import { joinPath } from "./file-paths.ts";
import { rememberFileRoot } from "./file-queries.ts";
import { useSpaceFiles } from "./space-files.ts";

/** What a row of the rail does with its file, by the path in the shown folder. */
export function useFileActions(root: FilesRootInfo | null) {
  const { files, environmentId, coreId, openAsPane, insertPath } = useSpaceFiles();
  const queryClient = useQueryClient();
  const { open } = usePeek();
  const rail = use(FilesRailContext);
  const absolute = (path: string) => joinPath(root?.rootPath ?? "", path);
  return {
    absolute,
    peek(path: string) {
      if (!root) return;
      const reference = { environmentId, coreId, path: absolute(path) };
      rememberFileRoot(queryClient, files, reference, { root, relativePath: path });
      open({ kind: "file", reference });
      // There the rail lies over the panes, and so over the peek.
      if (rail?.overlay) rail.setOpen(false);
    },
    showChange: (path: string) => open({ kind: "changes", path }),
    pin(path: string) {
      openAsPane(absolute(path));
      if (rail?.overlay) rail.setOpen(false);
    },
    insert(path: string) {
      insertPath(absolute(path));
      if (rail?.overlay) rail.setOpen(false);
    },
  };
}

export type FileActions = ReturnType<typeof useFileActions>;
