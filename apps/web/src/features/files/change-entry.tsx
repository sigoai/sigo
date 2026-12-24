import type { FilesChangeEntry } from "@sigo/files/contract";

import { ChangeCounts } from "../../ui/code/file-diff-view.tsx";
import { cn } from "../../ui/index.ts";
import { splitPath } from "./file-paths.ts";

export const canPinChange = ({ status, binary }: FilesChangeEntry): boolean =>
  status !== "deleted" && !binary;

export const folderLabel = (path: string): string => splitPath(path).folder || "Folder root";

/** A changed file by name over folder, with its counts (DeskFiles and DeskChanges boards). */
export function ChangeEntryLabel({
  entry,
  colored = false,
  strong = false,
}: {
  readonly entry: FilesChangeEntry;
  /** The rail colors new and deleted names; the sheet leaves color to the lines. */
  readonly colored?: boolean;
  readonly strong?: boolean;
}) {
  const { path, status } = entry;
  const deleted = status === "deleted";
  return (
    <>
      <span className="flex min-w-0 flex-1 flex-col text-left">
        <span
          className={cn(
            "truncate text-body",
            strong && "font-medium",
            deleted && "line-through",
            deleted && (colored ? "text-fg-diff-removed" : "text-fg-muted"),
            colored && status === "added" && "text-fg-diff-added",
          )}
        >
          {splitPath(path).name}
        </span>
        <span className="truncate text-label text-fg-subtle">{folderLabel(path)}</span>
      </span>
      <ChangeCounts added={entry.added ?? 0} removed={entry.removed ?? 0} />
    </>
  );
}
