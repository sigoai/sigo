import {
  undoTaskStatusDeleteOptimistically,
  undoTaskStatusOptimistically,
  undoTaskStatusRoleMoveOptimistically,
} from "@sigo/tasks/client";
import type { TaskStatusRow } from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { WorkspaceSyncMutationRejectedError } from "@sigo/workspaces/headless";
import { useState } from "react";

import type { WorkspaceStatusNotice } from "./workspace-status-notice.tsx";

type UndoKind = "status" | "role" | "delete";

export interface StatusUndoPreview {
  readonly restore?: readonly TaskStatusRow[] | undefined;
  readonly remove?: readonly string[] | undefined;
  readonly restoreStatus?: TaskStatusRow | undefined;
  readonly restoreTarget?: TaskStatusRow | undefined;
}

function rejectionMessage(error: unknown): string {
  return error instanceof WorkspaceSyncMutationRejectedError
    ? error.rejection.reason
    : "Could not save the status.";
}

/** Notice, Undo preview, and rejection handling shared by Workspace status settings actions. */
export function useWorkspaceStatusNotice(session: WorkspaceSyncSession) {
  const [notice, setNotice] = useState<WorkspaceStatusNotice>();

  function reportUndoFailure(error: unknown) {
    setNotice({ title: "Could not undo", detail: rejectionMessage(error) });
  }

  function runUndo(operationId: string, preview: StatusUndoPreview, kind: UndoKind) {
    setNotice(undefined);
    const undo =
      kind === "delete"
        ? undoTaskStatusDeleteOptimistically(session, {
            operationId,
            ...(preview.restoreStatus && { restore: preview.restoreStatus }),
            ...(preview.restoreTarget && { restoreTarget: preview.restoreTarget }),
          })
        : kind === "role"
          ? undoTaskStatusRoleMoveOptimistically(session, {
              operationId,
              ...(preview.restore && { restore: preview.restore }),
            })
          : undoTaskStatusOptimistically(session, {
              operationId,
              ...(preview.restore && { restore: preview.restore }),
              ...(preview.remove && { remove: preview.remove }),
            });
    void undo.catch(reportUndoFailure);
  }

  function announce(
    title: string,
    detail: string | undefined,
    operationId: string,
    preview: StatusUndoPreview,
    confirmed: Promise<unknown>,
    kind: UndoKind = "status",
  ) {
    setNotice({
      title,
      ...(detail && { detail }),
      operationId,
      undo: () => runUndo(operationId, preview, kind),
    });
    void confirmed.catch((error: unknown) => {
      setNotice((current) =>
        current?.operationId === operationId ? { title: rejectionMessage(error) } : current,
      );
    });
  }

  return {
    notice,
    announce,
    clearNotice: () => setNotice(undefined),
    dismissNotice: () => setNotice(undefined),
    undoNotice: () => notice?.undo?.(),
  };
}
