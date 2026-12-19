/**
 * Files right sidebar projection slice types.
 *
 * Ownership: `SIGO-1112` (Files right rail and FilePeek viewer).
 * Extended in `SIGO-1112` when `SigoFiles` / `FilesService` bindings are wired.
 */
export interface FilesRailEntrySliceVm {
  readonly path: string;
  readonly name: string;
  readonly isDirectory: boolean;
  readonly expanded: boolean;
  readonly depth: number;
  readonly gitStatus: string | null;
}

export interface FilesRailSliceVm {
  readonly spaceId: string;
  readonly rootPath: string;
  readonly loading: boolean;
  readonly entries: readonly FilesRailEntrySliceVm[];
}
