import { assigneeAccountId, memberAssignee, sameAssignee } from "@sigo/tasks/contract";
import {
  planTaskLabelEdits,
  TASK_UPDATE_MANY_LIMIT,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import { ChartNoAxesColumnIncreasing, CircleDot, Tag, Trash2, UserRound, X } from "lucide-react";
import { useId, type ReactNode } from "react";

import { cn, Kbd } from "../../ui/index.ts";
import { TaskBulkLabelPicker } from "./task-bulk-label-picker.tsx";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import type { VirtualListItem } from "./task-list-items.ts";
import { TaskAssigneePicker, TaskPriorityPicker, TaskStatusPicker } from "./task-pickers.tsx";
import { resolvedTaskStatusId } from "./task-status-resolution.ts";
import { isAppleTaskKeyboard } from "./task-undo-stack.ts";
import type { TaskBulkLabelDraft, useTaskBulkActions } from "./use-task-bulk-actions.ts";

export type TaskBulkPicker = "status" | "priority" | "assignee" | "labels";

function sharedValue<K extends keyof TaskRow>(
  tasks: readonly TaskRow[],
  field: K,
): TaskRow[K] | undefined {
  const first = tasks[0]?.[field];
  return tasks.every((task) => task[field] === first) ? first : undefined;
}

function sharedAssignee(tasks: readonly TaskRow[]) {
  const first = tasks[0];
  if (!first || !tasks.every((task) => sameAssignee(task.assignee, first.assignee)))
    return undefined;
  return assigneeAccountId(first.assignee);
}

function sharedStatusId(
  tasks: readonly TaskRow[],
  statusById: ReadonlyMap<string, TaskStatusRow>,
): string | undefined {
  const first = tasks[0];
  if (!first) return undefined;
  const statusId = resolvedTaskStatusId(first.statusId, statusById);
  return tasks.every((task) => resolvedTaskStatusId(task.statusId, statusById) === statusId)
    ? statusId
    : undefined;
}

const actionClass =
  "inline-flex h-7.5 items-center gap-1.5 rounded-capsule border-0 bg-transparent px-2.5 font-medium outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected disabled:opacity-50";

function actionButton(label: string, shortcut: string, icon: ReactNode) {
  return (
    <button type="button" aria-keyshortcuts={shortcut} className={actionClass}>
      {icon}
      <span>{label}</span>
      <Kbd variant="plain" aria-hidden="true">
        {shortcut}
      </Kbd>
    </button>
  );
}

export function TaskBulkBar({
  tasks,
  labels,
  displayedLabelIds,
  currentAccountId,
  statuses,
  members,
  bulk,
}: {
  readonly tasks: readonly TaskRow[];
  readonly labels: WorkspaceTaskLabels;
  readonly displayedLabelIds: ReadonlyMap<string, readonly string[]>;
  readonly currentAccountId: string | null;
  readonly statuses: readonly TaskStatusRow[];
  readonly members: readonly WorkspaceMember[];
  readonly bulk: ReturnType<typeof useTaskBulkActions>;
}) {
  const {
    picker,
    setPicker,
    edit,
    labelDraft,
    setLabelDraft,
    commitLabels,
    erase,
    clearSelection,
  } = bulk;
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const sharedStatus = sharedStatusId(tasks, statusById);
  const overLimit = tasks.length > TASK_UPDATE_MANY_LIMIT;
  const reasonId = useId();
  const count = `${String(tasks.length)} selected`;
  const icon = "size-3.5 flex-none text-fg-muted";
  return (
    <div
      role="toolbar"
      aria-label="Selected Tasks"
      aria-describedby={overLimit ? reasonId : undefined}
      data-slot="task-bulk-bar"
      className="absolute bottom-[calc(--spacing(5)+var(--waiting-card,0rem))] left-1/2 z-(--z-overlay) flex h-11 max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-0.5 rounded-capsule bg-surface-popover pr-1.5 pl-4 text-body whitespace-nowrap text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
    >
      <span aria-live="polite" className="font-semibold tabular-nums">
        {count}
      </span>
      {overLimit && (
        <span id={reasonId} className="truncate px-2 text-label text-fg-muted">
          You can change or delete up to {String(TASK_UPDATE_MANY_LIMIT)} Tasks at once.
        </span>
      )}
      {!overLimit && (
        <>
          <span aria-hidden="true" className="ml-2 h-5 w-px bg-line-overlay" />
          <TaskStatusPicker
            value={sharedStatus}
            statuses={statuses}
            side="top"
            open={picker === "status"}
            onOpenChange={(open) => setPicker(open ? "status" : null)}
            onChange={(statusId) => {
              const targetStatusId = resolvedTaskStatusId(statusId, statusById);
              if (targetStatusId === sharedStatus) return;
              edit({ statusId: targetStatusId }, "Status");
            }}
            trigger={actionButton("Status", "S", <CircleDot aria-hidden="true" className={icon} />)}
          />
          <TaskPriorityPicker
            value={sharedValue(tasks, "priority")}
            side="top"
            open={picker === "priority"}
            onOpenChange={(open) => setPicker(open ? "priority" : null)}
            onChange={(priority) => edit({ priority }, "Priority")}
            trigger={actionButton(
              "Priority",
              "P",
              <ChartNoAxesColumnIncreasing aria-hidden="true" className={icon} />,
            )}
          />
          <TaskBulkLabelPicker
            tasks={tasks}
            labels={labels}
            displayedLabelIds={displayedLabelIds}
            currentAccountId={currentAccountId}
            open={picker === "labels"}
            onOpenChange={(open) => setPicker(open ? "labels" : null)}
            draft={labelDraft}
            setDraft={setLabelDraft}
            onCommit={commitLabels}
            trigger={actionButton("Labels", "L", <Tag aria-hidden="true" className={icon} />)}
          />
          <TaskAssigneePicker
            value={sharedAssignee(tasks)}
            count={tasks.length}
            canUnassign={tasks.some((task) => task.assignee !== null)}
            members={members}
            side="top"
            open={picker === "assignee"}
            onOpenChange={(open) => setPicker(open ? "assignee" : null)}
            onChange={(accountId) => edit({ assignee: memberAssignee(accountId) }, "Assignee")}
            trigger={actionButton(
              "Assign…",
              "A",
              <UserRound aria-hidden="true" className={icon} />,
            )}
          />
          <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-line-overlay" />
          <button
            type="button"
            aria-keyshortcuts="Meta+Backspace Control+Backspace"
            onClick={erase}
            className={cn(actionClass, "text-danger")}
          >
            <Trash2 aria-hidden="true" className="size-3.5" />
            <span>Delete</span>
            <Kbd variant="plain" aria-hidden="true" className="opacity-100">
              {isAppleTaskKeyboard ? "\u2318\u232b" : "Ctrl+Backspace"}
            </Kbd>
          </button>
        </>
      )}
      <button
        type="button"
        aria-label="Clear selection"
        aria-keyshortcuts="Escape"
        onClick={clearSelection}
        className={actionClass}
      >
        <X aria-hidden="true" className="size-3.5 text-fg-subtle" />
      </button>
    </div>
  );
}

export function projectBulkTaskLabels(
  items: readonly VirtualListItem[],
  selected: readonly TaskRow[],
  labels: WorkspaceTaskLabels,
  draft: TaskBulkLabelDraft | undefined,
) {
  const displayedLabelIds = new Map<string, readonly string[]>();
  if (!draft?.edits.length) {
    return { items, bar: { labels, displayedLabelIds } };
  }
  const vocabulary = [...labels.vocabulary, ...draft.created];
  const byId = new Map(vocabulary.map((label) => [label.id, label]));
  for (const task of selected) {
    const { nextIds } = planTaskLabelEdits(task.labelIds, draft.edits, byId, labels.groups);
    displayedLabelIds.set(task.id, nextIds);
  }
  const displayedItems = items.map((item) => {
    if (item.kind !== "task") return item;
    const labelIds = displayedLabelIds.get(item.task.id);
    return labelIds ? { ...item, task: { ...item.task, labelIds: [...labelIds] } } : item;
  });
  return {
    items: displayedItems,
    bar: { labels: { ...labels, vocabulary, byId }, displayedLabelIds },
  };
}
