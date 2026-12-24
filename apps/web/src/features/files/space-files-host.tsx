import type { FilesFocusedRootTarget } from "@sigo/files/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { lazy, Suspense, use, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { toast } from "../../ui/index.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { usePeek } from "../peek/peek-slot.tsx";
import { FilesRailContext, useRightRailHost } from "../shell/right-rail-context.ts";
import { insertInto } from "../workbench/terminal-inserts.ts";
import { environmentFiles } from "./environment-files.ts";
import { shellWord, splitPath } from "./file-paths.ts";
import { SpaceFilesContext, type SpaceFiles } from "./space-files.ts";
import { useFilesTree } from "./use-files-tree.ts";

const FilesRail = lazy(() =>
  import("./files-rail.tsx").then(({ FilesRail: component }) => ({ default: component })),
);

/** `Insert path`: types the path as one word, or says why it could not. */
function insertPath(terminal: TerminalReference | undefined, path: string): void {
  if (!terminal) {
    toast.error("Nothing was inserted: no terminal on this computer", {
      description: "Select a terminal on the computer that has the file, then try again.",
    });
    return;
  }
  const word = shellWord(path);
  if (word === undefined)
    toast.error("Nothing was inserted: this path can't be used", {
      description: "Rename the file without special characters, then try again.",
    });
  else if (!insertInto(terminal, word))
    toast.error("Nothing was inserted: the terminal isn't ready", {
      description: "Wait until it is connected, then try again.",
    });
}

/** Files of the Space in front: its rail, and what a file does with the panes. */
export function SpaceFilesHost({
  coreId,
  focusedRoot,
  cwd,
  openFile,
  typeInFront,
  children,
}: {
  readonly coreId: string;
  readonly focusedRoot: FilesFocusedRootTarget;
  /** Where the focused terminal is, when it says so. */
  readonly cwd: string | undefined;
  /** Opens a file beside the focused pane. False when there is no such pane any more. */
  readonly openFile: (path: string) => Promise<boolean>;
  /** Gives the keyboard to the focused pane. */
  readonly typeInFront: () => void;
  readonly children: ReactNode;
}) {
  const { client, environmentId } = useEnvironmentContext();
  const files = environmentFiles(client);
  const tree = files.treeOf(coreId);
  const rail = use(FilesRailContext);
  const host = useRightRailHost();
  const { target, closeThen } = usePeek();
  const open = rail?.open ?? false;
  /** Files on their way to a pane: pressing again must not open a second one. */
  const pinning = useRef(new Set<string>());
  const retry = useFilesTree(files, tree, {
    enabled: open || target?.kind === "changes",
    focusedRoot,
    cwd,
  });
  const terminal = focusedRoot.kind === "terminal" ? focusedRoot.reference : undefined;
  const value: SpaceFiles = {
    files,
    tree,
    environmentId,
    coreId,
    openAsPane(path) {
      if (pinning.current.has(path)) return;
      pinning.current.add(path);
      const failed = () =>
        toast.error(`Couldn't open ${splitPath(path).name} as a pane`, {
          description: "Select an open pane on the computer that has the file, then try again.",
        });
      // A peek of the file stays until the pane is there, which then has the keyboard.
      openFile(path)
        .then((opened) => (opened ? closeThen(typeInFront) : failed()), failed)
        .finally(() => pinning.current.delete(path));
    },
    insertPath: (path) => insertPath(terminal, path),
  };
  return (
    <SpaceFilesContext value={value}>
      {children}
      {open &&
        host &&
        createPortal(
          <Suspense fallback={null}>
            <FilesRail onRetry={retry} />
          </Suspense>,
          host,
        )}
    </SpaceFilesContext>
  );
}
