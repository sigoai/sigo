import {
  leastUsedTaskLabelColor,
  resolveTaskLabels,
  taskLabelNameKey,
  type TaskLabelRow,
  type TaskRow,
} from "@sigo/tasks/contract";
import { uuidv7 } from "@sigo/workspaces/contract";
import { useRef, type ReactElement } from "react";

import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover.tsx";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import { TaskLabelPicker } from "./task-label-picker.tsx";
import type { TaskBulkLabelDraft } from "./use-task-bulk-actions.ts";

export function TaskBulkLabelPicker({
  tasks,
  labels,
  displayedLabelIds,
  currentAccountId,
  open,
  onOpenChange,
  draft,
  setDraft,
  onCommit,
  trigger,
}: {
  readonly tasks: readonly TaskRow[];
  readonly labels: WorkspaceTaskLabels;
  readonly displayedLabelIds: ReadonlyMap<string, readonly string[]>;
  readonly currentAccountId: string | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly draft: TaskBulkLabelDraft;
  readonly setDraft: (update: (draft: TaskBulkLabelDraft) => TaskBulkLabelDraft) => void;
  readonly onCommit: () => void;
  readonly trigger: ReactElement;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  function changeOpen(next: boolean) {
    if (!next && draft.edits.length > 0) onCommit();
    onOpenChange(next);
  }

  const { vocabulary, byId } = labels;
  const counts = new Map<string, number>();
  if (open) {
    for (const task of tasks) {
      const nextIds = displayedLabelIds.get(task.id) ?? task.labelIds;
      for (const { id } of resolveTaskLabels(nextIds, byId)) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
  }
  const assigned = vocabulary.filter(({ id }) => counts.get(id) === tasks.length);

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        variant="bare"
        aria-label={`Labels on ${String(tasks.length)} Tasks`}
        side="top"
        align="start"
        sideOffset={15}
        className="task-label-picker-panel max-w-[calc(100dvw-2rem)]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        {open && (
          <TaskLabelPicker
            labels={vocabulary}
            groups={labels.groups}
            assigned={assigned}
            selection={{ counts, total: tasks.length }}
            getRecent={labels.recent}
            onAddStarterLabels={labels.addStarterLabels}
            inputRef={inputRef}
            onToggle={(id, add) =>
              setDraft((current) => ({
                ...current,
                edits: [...current.edits, add ? { addLabelIds: [id] } : { removeLabelIds: [id] }],
              }))
            }
            onCreate={(name) => {
              const now = Date.now();
              const id = uuidv7(now);
              const label: TaskLabelRow = {
                id,
                name,
                nameKey: taskLabelNameKey(name),
                description: "",
                color: leastUsedTaskLabelColor(vocabulary),
                groupId: null,
                mergedIntoId: null,
                archivedAt: null,
                deletedAt: null,
                createdBy: currentAccountId ?? "",
                updatedBy: currentAccountId ?? "",
                createdAt: now,
                updatedAt: now,
              };
              setDraft((current) => ({
                edits: [...current.edits, { addLabelIds: [id] }],
                created: [...current.created, label],
              }));
            }}
            onEscape={() => changeOpen(false)}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}
