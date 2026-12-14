import type { FilesTreeModel } from "@sigo/files/client";

import { FilePeekOverlay } from "../files/file-peek-overlay.tsx";
import { selectPeekPathFromRail, type FilePeekTarget } from "../files/file-peek-state.ts";
import type { WorkbenchPeekState } from "./workbench-stores.tsx";

// File peek sheet driven by the workbench frame: rail selection and open-as-pane.

export function WorkbenchFilePeek({
  target,
  peekState,
  model,
  railOpen,
  sidebarCollapsed,
  directoryName,
  filePanePinningEnabled,
  onOpenAsPane,
  onClose,
  setPeekState,
}: {
  target: FilePeekTarget | null;
  peekState: WorkbenchPeekState;
  model: FilesTreeModel;
  railOpen: boolean;
  sidebarCollapsed: boolean;
  directoryName: string | undefined;
  filePanePinningEnabled: boolean;
  onOpenAsPane: (target: FilePeekTarget) => void;
  onClose: () => void;
  setPeekState: (
    next: WorkbenchPeekState | ((current: WorkbenchPeekState) => WorkbenchPeekState),
  ) => void;
}) {
  return (
    <FilePeekOverlay
      target={target}
      restoreFocusOnClose={peekState.target === null && peekState.restoreFocus}
      model={model}
      railOpen={railOpen}
      sidebarCollapsed={sidebarCollapsed}
      onSelectPath={(nextPath) =>
        setPeekState((current) =>
          current.target?.kind === "file"
            ? {
                target: {
                  kind: "file",
                  target: selectPeekPathFromRail(
                    current.target.target,
                    model.getSnapshot(),
                    nextPath,
                    directoryName,
                  ),
                },
                restoreFocus: true,
              }
            : current,
        )
      }
      onOpenAsPane={filePanePinningEnabled ? onOpenAsPane : undefined}
      onClose={onClose}
    />
  );
}
