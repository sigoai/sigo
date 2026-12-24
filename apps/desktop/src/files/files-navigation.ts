import { type FilesRailSliceVm, SigoFiles } from "sigo-native";

import { type FileMove, type FileRow, listedRows, resolveMove } from "./files-keyboard.ts";

/** What the Files list and File Peek do to the rail. */
export interface FilesNavigation {
  readonly selectPath: (path: string) => void;
  readonly toggleDir: (path: string) => void;
  /** Shows the file in File Peek and selects it. */
  readonly openFile: (path: string, mode: "file" | "diff") => void;
  readonly closePeek: () => void;
  /** The diff of a changed file, `null` when its computer could not be asked. */
  readonly readChange: (path: string) => Promise<string | null>;
  /** Says why a file or folder of an offline computer does not open. */
  readonly refuseOffline?: (path: string) => void;
}

function run(action: () => void): void {
  try {
    action();
  } catch {
    // Non-fatal in standalone fixtures.
  }
}

export const nativeFilesNavigation: FilesNavigation = {
  selectPath: (path) => run(() => SigoFiles.selectPath(path)),
  toggleDir: (path) => run(() => SigoFiles.toggleDir(path)),
  openFile: (path, mode) => run(() => SigoFiles.openFilePeek(path, mode)),
  closePeek: () => run(() => SigoFiles.closeFilePeek()),
  readChange: (path) => SigoFiles.readChange(path),
};

/** An offline computer cannot read a file, so its rows only select and say why. */
export function peekFile(rail: FilesRailSliceVm, path: string, go: FilesNavigation): void {
  if (rail.offline) go.refuseOffline?.(path);
  else go.openFile(path, rail.activeTab === "changes" ? "diff" : "file");
}

/** Selects `row`. An open peek follows to files and keeps its file on a folder. */
export function goToRow(
  rail: FilesRailSliceVm,
  row: FileRow,
  peekOpen: boolean,
  go: FilesNavigation,
): void {
  if (peekOpen && !row.isDirectory && !rail.offline) peekFile(rail, row.path, go);
  else go.selectPath(row.path);
}

export function moveSelection(
  rail: FilesRailSliceVm,
  to: FileMove,
  peekOpen: boolean,
  go: FilesNavigation,
): void {
  const result = resolveMove(listedRows(rail), rail.selectedPath, to);
  if ("select" in result) goToRow(rail, result.select, peekOpen, go);
  else if ("toggle" in result) go.toggleDir(result.toggle.path);
}

/** Absolute path of `path`, which is relative to the root of the rail. */
export function absolutePath(rail: FilesRailSliceVm, path: string): string {
  return rail.rootPath.length > 0 ? `${rail.rootPath.replace(/\/$/, "")}/${path}` : path;
}
