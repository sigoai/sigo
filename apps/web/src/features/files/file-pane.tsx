import type { ReactNode } from "react";

import { ChangeCounts } from "../../ui/code/file-diff-view.tsx";
import { cn } from "../../ui/index.ts";
import { ViewSwitch } from "../../ui/view-switch.tsx";
import { usePeek, type FileReference } from "../peek/peek-slot.tsx";
import { FileBody, FileNote } from "./file-body.tsx";
import { useSpaceFiles } from "./space-files.ts";
import { useFile } from "./use-file.ts";

/** A file that stays beside the terminals: a pinned peek (FilePeek board, `peek=pane`). */
export function FilePane({
  reference,
  title,
  focused,
  actions,
  wrapTitle,
}: {
  readonly reference: FileReference;
  readonly title: string;
  readonly focused: boolean;
  readonly actions: ReactNode;
  readonly wrapTitle: (title: ReactNode) => ReactNode;
}) {
  const { open } = usePeek();
  const { files } = useSpaceFiles();
  const file = useFile(files, reference);
  return (
    <section
      aria-label={`${title} file pane`}
      data-slot="file-pane"
      className="flex min-h-0 min-w-0 flex-1 flex-col text-fg"
    >
      <div className="flex h-8 flex-none items-center gap-2 border-b border-line-hair px-3.5">
        {wrapTitle(
          <h1
            data-slot="pane-title"
            title={reference.path}
            className={cn(
              "m-0 min-w-0 truncate text-body font-semibold",
              !focused && "text-fg-muted",
              file.gone && "line-through",
            )}
          >
            {title}
          </h1>,
        )}
        <div className="ms-auto flex flex-none items-center gap-1">
          {file.changed && <ChangeCounts {...file.changed} />}
          {file.views.length > 0 && (
            <ViewSwitch views={file.views} view={file.view} onView={file.onView} />
          )}
          {actions}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col pt-1">
        <FileNote note={file.note} />
        <FileBody
          state={file}
          place={file.place}
          path={reference.path}
          onOpenFile={(path) => open({ kind: "file", reference: { ...reference, path } })}
        />
      </div>
    </section>
  );
}
