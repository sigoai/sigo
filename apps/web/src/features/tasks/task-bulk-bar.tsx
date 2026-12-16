import {
  TASK_UPDATE_MANY_LIMIT,
  type TaskBulkPatch,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import { ChartNoAxesColumnIncreasing, CircleDot, Trash2, UserRound, X } from "lucide-react";
import { useId, type ReactNode } from "react";

import { cn, Kbd } from "../../ui/index.ts";
import { TaskOwnerPicker, TaskPriorityPicker, TaskStatusPicker } from "./task-pickers.tsx";
import { isAppleTaskKeyboard } from "./task-undo-stack.ts";

export type TaskBulkPicker = "status" | "priority" | "owner";

function sharedValue<K extends keyof TaskRow>(
  tasks: readonly TaskRow[],
  field: K,
): TaskRow[K] | undefined {
  const first = tasks[0]?.[field];
  return tasks.every((task) => task[field] === first) ? first : undefined;
}

const actionClass =
  "inline-flex h-7.5 items-center gap-1.5 rounded-capsule border-0 bg-transparent px-2.5 font-medium outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50";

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
  statuses,
  members,
  picker,
  setPicker,
  onEdit,
  onDelete,
  onClear,
}: {
  readonly tasks: readonly TaskRow[];
  readonly statuses: readonly TaskStatusRow[];
  readonly members: readonly WorkspaceMember[];
  readonly picker: TaskBulkPicker | null;
  readonly setPicker: (kind: TaskBulkPicker | null) => void;
  readonly onEdit: (patch: TaskBulkPatch, field: string) => void;
  readonly onDelete: () => void;
  readonly onClear: () => void;
}) {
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
      className="absolute bottom-5 left-1/2 z-(--z-overlay) flex h-11 max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-0.5 rounded-capsule bg-surface-popover pr-1.5 pl-4 text-body whitespace-nowrap text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
    >
      <span aria-live="polite" className="font-semibold tabular-nums">
        {count}
      </span>
      {overLimit && (
        <span id={reasonId} className="truncate px-2 text-caption text-fg-muted">
          You can change or delete up to {String(TASK_UPDATE_MANY_LIMIT)} Tasks at once.
        </span>
      )}
      {!overLimit && (
        <>
          <span aria-hidden="true" className="ml-2 h-5 w-px bg-line-overlay" />
          <TaskStatusPicker
            value={sharedValue(tasks, "statusId")}
            statuses={statuses}
            side="top"
            open={picker === "status"}
            onOpenChange={(open) => setPicker(open ? "status" : null)}
            onChange={(statusId) => onEdit({ statusId }, "Status")}
            trigger={actionButton("Status", "S", <CircleDot aria-hidden="true" className={icon} />)}
          />
          <TaskPriorityPicker
            value={sharedValue(tasks, "priority")}
            side="top"
            open={picker === "priority"}
            onOpenChange={(open) => setPicker(open ? "priority" : null)}
            onChange={(priority) => onEdit({ priority }, "Priority")}
            trigger={actionButton(
              "Priority",
              "P",
              <ChartNoAxesColumnIncreasing aria-hidden="true" className={icon} />,
            )}
          />
          <TaskOwnerPicker
            value={sharedValue(tasks, "ownerId")}
            members={members}
            side="top"
            open={picker === "owner"}
            onOpenChange={(open) => setPicker(open ? "owner" : null)}
            onChange={(ownerId) => onEdit({ ownerId }, "Owner")}
            trigger={actionButton("Owner", "A", <UserRound aria-hidden="true" className={icon} />)}
          />
          <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-line-overlay" />
          <button
            type="button"
            aria-keyshortcuts="Meta+Backspace Control+Backspace"
            onClick={onDelete}
            className={cn(actionClass, "text-danger")}
          >
            <Trash2 aria-hidden="true" className="size-3.5" />
            <span>Delete</span>
            <Kbd variant="plain" aria-hidden="true">
              {isAppleTaskKeyboard ? "\u2318\u232b" : "Ctrl+Backspace"}
            </Kbd>
          </button>
        </>
      )}
      <button
        type="button"
        aria-label="Clear selection"
        aria-keyshortcuts="Escape"
        onClick={onClear}
        className={actionClass}
      >
        <X aria-hidden="true" className="size-3.5 text-fg-subtle" />
      </button>
    </div>
  );
}
