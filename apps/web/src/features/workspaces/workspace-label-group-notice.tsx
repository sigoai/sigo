import { editTaskLabelGroupsOptimistically } from "@sigo/tasks/client";
import type { EditTaskLabelGroupsInput, EditTaskLabelGroupsResult } from "@sigo/tasks/contract";
import { type WorkspaceSyncSession } from "@sigo/workspaces/client";
import { WorkspaceSyncMutationRejectedError } from "@sigo/workspaces/headless";
import { X } from "lucide-react";
import { useState } from "react";

import { Button, cn } from "../../ui/index.ts";

export interface LabelGroupNotice {
  readonly title: string;
  readonly detail?: string;
  readonly operationId?: string;
}

export function labelGroupNotice(
  edit: EditTaskLabelGroupsInput,
  result: EditTaskLabelGroupsResult,
): LabelGroupNotice | undefined {
  const { groupName, labelName, operationId, detachedLabels = 0, affectedTasks = 0 } = result;
  if (!operationId) return undefined;
  const keepsSeveral =
    affectedTasks === 1
      ? "1 Task keeps several until you change it."
      : `${affectedTasks} Tasks keep several until you change them.`;
  switch (edit.kind) {
    case "selection":
      return {
        title: `${groupName ?? "Group"} now allows ${edit.selection === "one" ? "one label" : "several labels"} per Task`,
        ...(affectedTasks > 0 && { detail: keepsSeveral }),
        operationId,
      };
    case "move":
      return {
        title: groupName
          ? `${labelName ?? "Label"} moved to ${groupName}`
          : `${labelName ?? "Label"} is now without a group`,
        ...(affectedTasks > 0 && { detail: keepsSeveral }),
        operationId,
      };
    case "delete":
      return {
        title: `${groupName ?? "Group"} deleted`,
        ...(detachedLabels > 0 && {
          detail:
            detachedLabels === 1
              ? "Its label is now without a group."
              : `Its ${detachedLabels} labels are now without a group.`,
        }),
        operationId,
      };
    default:
      return undefined;
  }
}

export function WorkspaceLabelGroupNotice({
  notice,
  onUndo,
  onDismiss,
}: {
  readonly notice: LabelGroupNotice;
  readonly onUndo: (id: string) => void;
  readonly onDismiss: () => void;
}) {
  return (
    <div className="absolute bottom-6 left-1/2 z-(--z-overlay) flex -translate-x-1/2 items-center gap-3 rounded-card bg-surface-popover px-4 py-3 text-body shadow-overlay ring-1 ring-line-overlay">
      <div role={notice.operationId ? "status" : "alert"}>
        <p className={cn("m-0 text-body font-medium", !notice.operationId && "text-danger")}>
          {notice.title}
        </p>
        {notice.detail && <p className="m-0 text-label text-fg-muted">{notice.detail}</p>}
      </div>
      {notice.operationId && (
        <Button
          type="button"
          variant="secondary"
          size="small"
          onClick={() => {
            if (notice.operationId) onUndo(notice.operationId);
          }}
        >
          Undo
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="small"
        iconOnly
        aria-label="Dismiss notice"
        onClick={onDismiss}
      >
        <X aria-hidden="true" className="size-3" />
      </Button>
    </div>
  );
}

export function useWorkspaceLabelGroupNotice(
  session: WorkspaceSyncSession,
  currentAccountId: string | null,
  reportFailure: (error: unknown) => void,
  clearError: () => void,
) {
  const [groupNotice, setGroupNotice] = useState<LabelGroupNotice>();
  function clearGroupNotice() {
    setGroupNotice(undefined);
  }
  function runGroupEdit(
    edit: Exclude<EditTaskLabelGroupsInput, { kind: "starter" }> | { kind: "starter" },
  ) {
    clearError();
    setGroupNotice(undefined);
    return editTaskLabelGroupsOptimistically(session, edit, currentAccountId)
      .then((result) => {
        if (edit.kind !== "starter") setGroupNotice(labelGroupNotice(edit, result));
        return result;
      })
      .catch((error: unknown) => {
        if (edit.kind === "undo") {
          setGroupNotice({
            title: "Could not undo",
            detail:
              error instanceof WorkspaceSyncMutationRejectedError
                ? error.rejection.reason
                : "Nothing was changed.",
          });
        } else reportFailure(error);
        return undefined;
      });
  }

  return { groupNotice, clearGroupNotice, runGroupEdit };
}
