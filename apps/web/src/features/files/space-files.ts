import type { FilesTreeModel } from "@sigo/files/client";
import { createContext, use } from "react";

import type { EnvironmentFiles } from "./environment-files.ts";

/** Files of the computer in front, and what the Space in front does with one. */
export interface SpaceFiles {
  readonly files: EnvironmentFiles;
  /** The focused folder: its files and its changes. */
  readonly tree: FilesTreeModel;
  readonly environmentId: string;
  readonly coreId: string;
  /** Pins a file beside the focused pane and closes its peek; it says itself when that fails. */
  readonly openAsPane: (path: string) => void;
  /** Types a path into the focused terminal, and never sends it. */
  readonly insertPath: (path: string) => void;
}

export const SpaceFilesContext = createContext<SpaceFiles | undefined>(undefined);

export function useSpaceFiles(): SpaceFiles {
  const files = use(SpaceFilesContext);
  if (!files) throw new Error("Files need a Space around them.");
  return files;
}
