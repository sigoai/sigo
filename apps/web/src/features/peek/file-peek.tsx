import { FileText, X } from "lucide-react";

import { ChangeCounts } from "../../ui/code/file-diff-view.tsx";
import { Button } from "../../ui/index.ts";
import { ViewSwitch } from "../../ui/view-switch.tsx";
import { FileBody, FileNote } from "../files/file-body.tsx";
import { FileMenu } from "../files/file-menu.tsx";
import { splitPath } from "../files/file-paths.ts";
import { useSpaceFiles } from "../files/space-files.ts";
import { useFile } from "../files/use-file.ts";
import { usePreviewKeys } from "../files/use-preview-keys.ts";
import { ONE_PANE_BELOW_PX } from "../shell/shell-layout.ts";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";
import { useViewportWidth } from "../shell/viewport-width.ts";
import { PeekSheet } from "./peek-sheet.tsx";
import { usePeek, type FilePeekTarget } from "./peek-slot.tsx";

function OpenFile({ target, close }: { target: FilePeekTarget; close: () => void }) {
  const { open } = usePeek();
  const { files, openAsPane } = useSpaceFiles();
  const { reference, line } = target;
  const file = useFile(files, reference, target.changes ? "changes" : line ? "file" : undefined);
  const { name } = splitPath(reference.path);
  const narrow = useViewportWidth() < ONE_PANE_BELOW_PX;
  const pin = () => {
    close();
    openAsPane(reference.path);
  };
  usePreviewKeys((key) => {
    if (key === "Enter" && file.pinnable) pin();
    else if (key === " ") close();
    else return false;
    return true;
  });
  return (
    <PeekSheet
      slot="file-peek"
      label={`${name} peek`}
      width="page"
      header={
        <>
          <FileText aria-hidden="true" className="size-4 flex-none text-fg-muted" />
          <h2
            className={`m-0 min-w-0 truncate text-body-lg font-semibold ${file.gone ? "text-fg-muted line-through" : ""}`}
            title={reference.path}
          >
            {name}
          </h2>
          <span className="min-w-0 flex-1 truncate text-body text-fg-subtle">
            {file.place ? splitPath(file.place.path).folder || "Folder root" : ""}
          </span>
          {file.changed && !narrow && <ChangeCounts {...file.changed} />}
          {file.views.length > 0 && (
            <ViewSwitch views={file.views} view={file.view} onView={file.onView} />
          )}
          {file.pinnable && !narrow && (
            <Button type="button" variant="secondary" size="small" onClick={pin}>
              Open as pane
            </Button>
          )}
          <FileMenu
            path={reference.path}
            relative={file.place?.path}
            onOpenAsPane={narrow && file.pinnable ? pin : undefined}
            onLeave={close}
          />
          <button
            type="button"
            aria-label="Close"
            title="Close"
            className={iconButtonClass}
            onClick={close}
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </>
      }
    >
      <FileNote note={file.note} />
      <FileBody
        state={file}
        place={file.place}
        path={reference.path}
        line={line}
        onOpenFile={(path) => open({ kind: "file", reference: { ...reference, path } })}
      />
    </PeekSheet>
  );
}

/** One file over the panes, only to be looked at (decisions 0081 and 0187). */
export function FilePeek({ target, close }: { target: FilePeekTarget; close: () => void }) {
  const { environmentId, coreId, path } = target.reference;
  // Another file starts at its own first view.
  const key = JSON.stringify([environmentId, coreId, path, target.line, target.changes]);
  return <OpenFile key={key} target={target} close={close} />;
}
