import type { TaskRow, TaskStatusRow } from "@sigo/tasks/contract";

import { TaskPickerDialog } from "./task-picker-dialog.tsx";

export type TaskParentPickerMode = "parent" | "child";

export function TaskParentPicker({
  mode,
  task,
  rows,
  excluded,
  statuses,
  onClose,
  onSelect,
}: {
  readonly mode: TaskParentPickerMode;
  readonly task: TaskRow;
  readonly rows: readonly TaskRow[];
  readonly excluded: ReadonlySet<string>;
  readonly statuses: readonly TaskStatusRow[];
  readonly onClose: () => void;
  readonly onSelect: (task: TaskRow) => void;
}) {
  return (
    <TaskPickerDialog
      title={mode === "parent" ? "Sub-task of..." : "Parent of..."}
      description={mode === "parent" ? "Make this a sub-task of..." : "Add an existing sub-task..."}
      task={task}
      rows={rows}
      statuses={statuses}
      hidden={excluded}
      noteFor={(row) => {
        if (mode === "parent" && row.id === task.parentTaskId)
          return { text: "Current parent", disabled: false };
        if (mode === "child" && row.parentTaskId === task.id)
          return { text: "Sub-task", set: true, disabled: true };
        return undefined;
      }}
      onClose={onClose}
      onSelect={onSelect}
    />
  );
}
