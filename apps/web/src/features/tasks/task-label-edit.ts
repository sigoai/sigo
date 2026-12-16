import {
  createTaskLabelOptimistically,
  restoreTaskLabelOptimistically,
  taskLabelsCollectionDescriptor,
  tasksCollectionDescriptor,
  type TaskLabelRestorePreview,
  undoTaskLabelsOptimistically,
  updateTaskOptimistically,
} from "@sigo/tasks/client";
import {
  diffTaskLabelAssignments,
  type TaskLabelChanges,
  type TaskRow,
} from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import { formatTaskRef, type WorkspaceTasksContextValue } from "./workspace-tasks-sync-helpers.ts";

export interface TaskLabelEdit {
  toggle(id: string, add: boolean): void;
  replace(changes: {
    readonly added: readonly string[];
    readonly removed: readonly string[];
  }): void;
  create(name: string): void;
  restore(id: string): void;
  finish(): void;
}

const NO_CHANGES: TaskLabelChanges = { added: [], removed: [] };

export function startTaskLabelEdit({
  session,
  task,
  currentAccountId,
  workspaceKey,
  recordWorkspaceUndo,
  recordRecent,
}: {
  readonly session: WorkspaceSyncSession;
  readonly task: TaskRow;
  readonly currentAccountId: string | null;
  readonly workspaceKey: string;
  readonly recordRecent: (ids: readonly string[]) => void;
  readonly recordWorkspaceUndo: WorkspaceTasksContextValue["recordWorkspaceUndo"];
}): TaskLabelEdit {
  const labelOperationId = uuidv7();
  const tasks = session.getCollection(tasksCollectionDescriptor);
  const steps: {
    changes: TaskLabelChanges;
    restored: TaskLabelRestorePreview | undefined;
    pending: boolean;
  }[] = [];
  let closed = false;
  let unregister: (() => void) | undefined;

  function updateNotice() {
    if (!closed) return;
    if (
      steps.some(
        ({ changes, restored }) => restored || changes.added.length || changes.removed.length,
      )
    ) {
      unregister ??= recordWorkspaceUndo(
        labelOperationId,
        formatTaskRef(task, workspaceKey) + " labels changed",
        () => {
          void undoTaskLabelsOptimistically(session, {
            operationId: labelOperationId,
            changes: [{ id: task.id, ...combineChanges(steps.map(({ changes }) => changes)) }],
            restored: steps.flatMap(({ restored }) => (restored ? [restored] : [])),
          }).catch(() => {
            // Workspace sync reports the rejection and removes the optimistic inverse.
          });
        },
      );
    } else if (steps.every(({ pending }) => !pending)) {
      unregister?.();
    }
  }

  function write(
    start: (
      report: (changes: TaskLabelChanges | undefined, restored?: TaskLabelRestorePreview) => void,
    ) => Promise<unknown>,
    restored?: TaskLabelRestorePreview,
  ) {
    const before = tasks.get(task.id)?.labelIds ?? [];
    const step = { changes: NO_CHANGES, restored, pending: true };
    steps.push(step);
    const confirmed = start((changes, receipt) => {
      step.changes = changes ?? NO_CHANGES;
      step.restored = receipt;
      step.pending = false;
      updateNotice();
    });
    step.changes = diffTaskLabelAssignments(before, tasks.get(task.id)?.labelIds ?? []);
    recordRecent(step.changes.added);
    void confirmed.catch(() => {
      // Workspace sync reports each rejected write. A rejected step contributes no inverse.
      step.changes = NO_CHANGES;
      step.restored = undefined;
      step.pending = false;
      updateNotice();
    });
  }

  function replace({
    added,
    removed,
  }: {
    readonly added: readonly string[];
    readonly removed: readonly string[];
  }) {
    write(
      (onLabelChanges) =>
        updateTaskOptimistically(session, {
          id: task.id,
          labelOperationId,
          onLabelChanges,
          addLabelIds: added,
          removeLabelIds: removed,
        }).confirmed,
    );
  }

  return {
    replace,
    toggle(id, add) {
      replace({ added: add ? [id] : [], removed: add ? [] : [id] });
    },
    create(name) {
      write(
        (onLabelChanges) =>
          createTaskLabelOptimistically(session, {
            name,
            taskId: task.id,
            actorAccountId: currentAccountId ?? undefined,
            labelOperationId,
            onLabelChanges,
          }).confirmed,
      );
    },
    restore(id) {
      const label = session.getCollection(taskLabelsCollectionDescriptor).get(id);
      write(
        (report) =>
          restoreTaskLabelOptimistically(
            session,
            { id, taskId: task.id, labelOperationId },
            (changes, { label: confirmed, restoredFromArchivedAt }) =>
              report(
                changes,
                restoredFromArchivedAt === undefined
                  ? undefined
                  : { label: confirmed, archivedAt: restoredFromArchivedAt },
              ),
          ),
        label?.archivedAt != null ? { label, archivedAt: label.archivedAt } : undefined,
      );
    },
    finish() {
      closed = true;
      updateNotice();
    },
  };
}

function combineChanges(steps: readonly TaskLabelChanges[]): TaskLabelChanges {
  const added = new Set<string>();
  const removed = new Set<string>();
  for (const step of steps) {
    for (const id of step.added) {
      if (!removed.delete(id)) added.add(id);
    }
    for (const id of step.removed) {
      if (!added.delete(id)) removed.add(id);
    }
  }
  return { added: [...added], removed: [...removed] };
}
