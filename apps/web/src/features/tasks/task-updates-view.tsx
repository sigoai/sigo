import { markUpdatesReadOptimistically } from "@sigo/comments/client";
import { ALL_TASKS_VIEW, type SubTaskProgress, type TaskRow } from "@sigo/tasks/contract";
import { useTaskUpdates, useWorkspaceTaskStatuses } from "@sigo/tasks/headless";
import { useRef, useState } from "react";

import { Button, EmptyPage } from "../../ui/index.ts";
import type { TaskListCanvasHandle } from "./task-list-canvas.tsx";
import type { VirtualListItem } from "./task-list-items.ts";
import { taskListRowActions } from "./task-list-row-actions.ts";
import { useTaskListRowState } from "./task-list-row-state.ts";
import type { TaskListViewProps } from "./task-list-view.tsx";
import { TaskListVirtualRows } from "./task-list-virtual-rows.tsx";
import { widestTaskNumber } from "./task-row-number.tsx";
import { keepTaskSourceList } from "./task-source-list.ts";
import { TaskUndoToast } from "./task-undo-toast.tsx";
import { taskViewActions } from "./task-view-actions.ts";
import type { TaskViewFormTarget } from "./task-view-form.tsx";
import { TaskViewTabs } from "./task-view-tabs.tsx";
import { useTaskListClock } from "./use-task-list-clock.ts";
import { useTaskListKeyboard } from "./use-task-list-keyboard.ts";
import { rowsInOrder } from "./use-task-list-rows.ts";
import { useTaskListSelection } from "./use-task-list-selection.ts";
import { useTaskUpdateList, type UpdateRow } from "./use-task-update-list.ts";
import type { OpenTaskView } from "./use-task-view.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

const NOTHING: ReadonlyMap<string, never> = new Map<string, never>();
const NO_PROGRESS: ReadonlyMap<string, SubTaskProgress> = NOTHING;

function group(name: string, rows: readonly UpdateRow[]): VirtualListItem[] {
  if (rows.length === 0) return [];
  return [{ kind: "updates-header", name, count: rows.length }, ...rows];
}

function updateRows(listed: readonly UpdateRow[]): readonly VirtualListItem[] {
  // Mentions stand first in the list.
  const firstOther = listed.findIndex(({ update }) => update.waiting === null);
  const waitingCount = firstOther < 0 ? listed.length : firstOther;
  return [
    ...group("Needs you", listed.slice(0, waitingCount)),
    ...group("New", listed.slice(waitingCount)),
  ];
}

/**
 * What is new on the Tasks and Documents that a person follows (DeskTaskList board, `updates`; decision 0215). It is the
 * Task list with one order and nothing to arrange. Its rows come from the updates alone, so it opens as
 * fast in a large Workspace as in a small one.
 */
export function TaskUpdatesView({
  view,
  onOpenTask,
  now: fixedNow,
}: TaskListViewProps & { readonly view: OpenTaskView }) {
  const ctx = useWorkspaceTasksSession();
  const { session, workspace, members, currentAccountId, canMutate, workspaceKey } = ctx;
  const [viewForm, setViewForm] = useState<TaskViewFormTarget | null>(null);
  const now = useTaskListClock(fixedNow);
  const listed = useTaskUpdateList(session);
  const updates = useTaskUpdates(session);
  const items = updateRows(listed);
  const { items: statuses } = useWorkspaceTaskStatuses(session);
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const memberNameById = new Map(members.map(({ accountId, name }) => [accountId, name]));
  const widestNumber = widestTaskNumber(
    workspaceKey,
    items.flatMap((item) => (item.kind === "task" ? [item.task] : [])),
  );
  const rowState = useTaskListRowState();
  const { getRowOrder, resolveActive } = rowsInOrder(items);
  const selection = useTaskListSelection(false, [], getRowOrder);
  const canvasHandle = useRef<TaskListCanvasHandle>(null);

  function openTask(task: TaskRow) {
    keepTaskSourceList(workspace.id, getRowOrder());
    onOpenTask(task);
  }

  useTaskListKeyboard({
    canMutate,
    newTaskOpen: ctx.newTaskOpen,
    layout: "list",
    projectId: undefined,
    flatItems: items,
    getRowOrder,
    rowState,
    resolveActive,
    onOpenTask: openTask,
    openNewTask: ctx.openNewTask,
    deleteTask: ctx.deleteTask,
    scrollToTask: (occurrence) => canvasHandle.current?.scrollToTask(occurrence),
    closeFind: undefined,
    onSelectionShortcut: () => false,
  });

  function markAllAsRead() {
    const { mutationId, confirmed, undo } = markUpdatesReadOptimistically(
      session,
      listed.map(({ update }) => update),
    );
    // A refusal is reported through `onMutationRejected`.
    void confirmed.catch(() => undefined);
    ctx.recordWorkspaceUndo(mutationId, "Marked all as read", () => {
      void undo().catch(() => undefined);
    });
  }

  return (
    <div className="relative flex min-h-0 w-full flex-1 flex-col">
      <header
        data-slot="task-list-header"
        className="flex h-12 min-w-0 flex-none items-center gap-1.5 px-3"
      >
        <TaskViewTabs
          view={view}
          actions={canMutate ? taskViewActions(ctx, view) : undefined}
          workspaceName={workspace.name}
          currentAccountId={currentAccountId}
          form={viewForm}
          onFormChange={setViewForm}
        />
        {listed.length > 0 && (
          <button
            type="button"
            onClick={markAllAsRead}
            className="h-7 flex-none cursor-pointer rounded-capsule border-0 bg-transparent px-2.5 text-label text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            Mark all as read
          </button>
        )}
      </header>
      {listed.length === 0 ? (
        <EmptyPage
          title="Nothing new"
          detail="What is new on Tasks and Documents you follow shows up here."
        >
          <Button
            type="button"
            variant="secondary"
            onClick={() => void view.select(ALL_TASKS_VIEW.id)}
          >
            All tasks
          </Button>
        </EmptyPage>
      ) : (
        <TaskListVirtualRows
          canvas={{
            handle: canvasHandle,
            layout: items,
            items,
            name: [workspace.id, view.open.id].join(),
            spareRows: 3,
          }}
          rowState={rowState}
          selection={selection}
          display={{
            tasksById: NOTHING,
            projectsById: NOTHING,
            progressByParent: NO_PROGRESS,
            waitingByTask: NOTHING,
            statusById,
            isProjectList: false,
            updates,
            resolveActive,
          }}
          shared={{ workspaceKey, widestNumber, statuses, members, memberNameById, canMutate, now }}
          actions={{
            toggleClosedGroup: () => undefined,
            toggleTask: () => undefined,
            onOpenTask: openTask,
            deleteTask: ctx.deleteTask,
            ...taskListRowActions({
              updateTask: ctx.updateTask,
              closePicker: rowState.closePicker,
              workspaceKey,
              statusById,
              memberNameById,
            }),
          }}
        />
      )}
      {ctx.toastNotice && (
        <TaskUndoToast
          notice={ctx.toastNotice}
          onUndo={ctx.undoLast}
          onDismiss={ctx.dismissToast}
        />
      )}
    </div>
  );
}
