import type { CreateTasksOptimisticallyInput } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  findTaskStatusByRole,
  resolveSubTaskDefaults,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import {
  uuidv7,
  type Workspace,
  type WorkspaceMember,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import { useState } from "react";

import { NewTaskDialog, type NewTaskSubmitPayload } from "./new-task-dialog.tsx";
import { SubTaskComposer } from "./sub-task-composer.tsx";
import type { SelectedPastedSubTask } from "./sub-task-paste.ts";
import {
  clearNewTaskDraft,
  createBlankNewTaskDraft,
  readNewTaskDraft,
  writeNewTaskDraft,
  type NewTaskDraft,
} from "./task-draft-storage.ts";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";

export function SubTaskCreation({
  parent,
  childTasks,
  statuses,
  members,
  projects,
  workspace,
  serviceOrigin,
  currentAccountId,
  labels,
  initialDraft,
  composerOpen,
  onComposerOpenChange,
  onReturnFocus,
  onCreate,
  onCreateBatch,
  onExpandRows,
  getToken,
}: {
  readonly parent: TaskRow;
  readonly childTasks: readonly TaskRow[];
  readonly statuses: readonly TaskStatusRow[];
  readonly projects: readonly WorkspaceProject[];
  readonly members: readonly WorkspaceMember[];
  readonly workspace: Workspace;
  readonly serviceOrigin: string;
  readonly currentAccountId: string | null;
  readonly labels?: WorkspaceTaskLabels | undefined;
  readonly initialDraft?: NewTaskDraft | undefined;
  readonly composerOpen: boolean;
  readonly onComposerOpenChange: (open: boolean) => void;
  readonly onReturnFocus: () => void;
  readonly onCreate: (draft: NewTaskSubmitPayload) => void;
  readonly onCreateBatch: (input: CreateTasksOptimisticallyInput) => void;
  readonly onExpandRows: (ids: readonly string[]) => void;
  readonly getToken?: (() => Promise<string>) | undefined;
}) {
  const [dialogDraft, setDialogDraft] = useState<NewTaskDraft | null>(null);
  const defaultStatusId =
    findTaskStatusByRole(statuses, "new_task")?.id ??
    findTaskStatusByRole(DEFAULT_TASK_STATUSES, "new_task")?.id ??
    "";

  function saveDraft(draft: NewTaskDraft) {
    writeNewTaskDraft(serviceOrigin, workspace.id, draft, parent.id);
  }

  function create(draft: NewTaskSubmitPayload) {
    onCreate(draft);
    clearNewTaskDraft(serviceOrigin, workspace.id, parent.id);
  }

  function createBatch(rows: readonly SelectedPastedSubTask[], draft: NewTaskDraft) {
    const ids = new Map(rows.map(({ index }) => [index, uuidv7()]));
    const parents = new Set<string>();
    const tasks = rows.map(({ index, title, parentIndex }) => {
      const id = ids.get(index);
      const internalParentId = parentIndex === null ? undefined : ids.get(parentIndex);
      if (internalParentId) parents.add(internalParentId);
      return {
        ...(id && { id }),
        title,
        parentTaskId: internalParentId ?? parent.id,
        ...(!internalParentId && {
          priority: draft.priority,
          ownerId: draft.ownerId,
        }),
      };
    });
    onCreateBatch({ tasks });
    onExpandRows([...parents]);
  }

  function readInitialDraft() {
    return (
      initialDraft ??
      readNewTaskDraft(serviceOrigin, workspace.id, parent.id) ?? {
        ...createBlankNewTaskDraft(defaultStatusId),
        ...resolveSubTaskDefaults(
          parent,
          childTasks.map((child) => child.ownerId),
          currentAccountId,
        ),
      }
    );
  }

  return (
    <>
      {composerOpen && (
        <SubTaskComposer
          readInitialDraft={readInitialDraft}
          statuses={statuses}
          members={members}
          onDraftChange={saveDraft}
          onCreate={(draft) => create({ ...draft, parentTaskId: parent.id })}
          onCreateBatch={createBatch}
          onClose={() => {
            onComposerOpenChange(false);
            onReturnFocus();
          }}
          onExpand={(draft) => {
            saveDraft(draft);
            onComposerOpenChange(false);
            setDialogDraft(draft);
          }}
        />
      )}
      {dialogDraft && (
        <NewTaskDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setDialogDraft(null);
              onReturnFocus();
            }
          }}
          workspace={workspace}
          serviceOrigin={serviceOrigin}
          statuses={statuses}
          members={members}
          projects={projects}
          initialParent={parent}
          initialDraftOverride={dialogDraft}
          onCreate={create}
          labels={labels}
          getToken={getToken}
        />
      )}
    </>
  );
}
