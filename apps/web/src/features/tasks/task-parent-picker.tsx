import { resolveTaskStatus, type TaskRow, type TaskStatusRow } from "@sigo/tasks/contract";

import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../ui/index.ts";
import { TaskStatusGlyph } from "./task-glyphs.tsx";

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
  const byId = new Map(rows.filter((row) => row.deletedAt === null).map((row) => [row.id, row]));
  const candidates = [...byId.values()].filter((row) => !excluded.has(row.id));
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const title = mode === "parent" ? "Sub-task of..." : "Parent of...";
  const description =
    mode === "parent" ? "Make this a sub-task of..." : "Add an existing sub-task...";

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="palette"
        anchor="top"
        showCloseButton={false}
        className="gap-0 overflow-hidden bg-surface-popover p-0 sm:top-[min(16vh,8.75rem)] sm:max-w-150"
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">{description}</DialogDescription>
        <Command className="[&_[data-slot=command-input-wrapper]]:h-11 [&_[data-slot=command-input-wrapper]>svg]:hidden">
          <p className="pt-3.5 pr-5 pl-5 text-label text-fg-subtle">
            {task.identifier ? `${task.identifier} ${task.title}` : task.title}
          </p>
          <CommandInput aria-label={title} placeholder={description} className="text-body-lg" />
          <CommandList aria-label="Tasks">
            <CommandEmpty>No matching Tasks</CommandEmpty>
            {candidates.map((row) => {
              const parent = row.parentTaskId === null ? undefined : byId.get(row.parentTaskId);
              const current = mode === "parent" && row.id === task.parentTaskId;
              const directChild = mode === "child" && row.parentTaskId === task.id;
              return (
                <CommandItem
                  key={row.id}
                  value={row.id}
                  keywords={[row.identifier ?? "", row.title, parent?.title ?? ""]}
                  onSelect={() => onSelect(row)}
                  disabled={directChild}
                  className="min-h-9 gap-2.5 py-1 text-body font-normal"
                >
                  <TaskStatusGlyph
                    status={resolveTaskStatus(row.statusId, statusById)}
                    statuses={statuses}
                  />
                  {row.identifier && (
                    <span className="min-w-13 shrink-0 text-label text-fg-subtle tabular-nums">
                      {row.identifier}
                    </span>
                  )}
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    {parent && (
                      <>
                        <span
                          className="min-w-0 shrink-100 truncate text-fg-subtle"
                          title={parent.title}
                        >
                          {parent.title}
                        </span>
                        <span aria-hidden="true" className="shrink-0 text-fg-subtle">
                          ›
                        </span>
                      </>
                    )}
                    <span className="min-w-0 truncate">{row.title}</span>
                  </span>
                  {current && (
                    <span className="shrink-0 text-label text-fg-subtle">Current parent</span>
                  )}
                </CommandItem>
              );
            })}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
