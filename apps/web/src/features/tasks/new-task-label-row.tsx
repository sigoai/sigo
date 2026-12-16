import {
  TASK_LABEL_LIMIT,
  planTaskLabelDiff,
  resolveTaskLabel,
  resolveTaskLabels,
  type TaskLabelRow,
  type TaskRow,
} from "@sigo/tasks/contract";
import { Plus, Tag } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Popover, PopoverContent, PopoverTrigger, cn } from "../../ui/index.ts";
import type { NewTaskDraft } from "./task-draft-storage.ts";
import { TASK_LABEL_CHIP_CLASS, TaskLabelChip, TaskLabelDot } from "./task-label-chip.tsx";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import { TaskLabelPicker } from "./task-label-picker.tsx";

export function NewTaskLabelRow({
  labels,
  assigned,
  suggestions,
  open,
  onOpenChange,
  onToggle,
  onRestore,
}: {
  readonly labels: WorkspaceTaskLabels;
  readonly assigned: readonly TaskLabelRow[];
  readonly suggestions: readonly TaskLabelRow[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggle: (id: string, add: boolean) => void;
  readonly onRestore: (label: TaskLabelRow) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <div role="group" aria-label="Labels" className="flex h-6.5 min-w-0 items-center gap-1.5">
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="Change labels"
            aria-keyshortcuts="L"
            title="Change labels (L)"
            className={cn(
              TASK_LABEL_CHIP_CLASS,
              "h-6.5 flex-none cursor-pointer text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
              assigned.length > 0 && "size-6.5 justify-center p-0",
              open && "bg-fill-selected",
            )}
          >
            <Tag aria-hidden="true" className="size-3" />
            {assigned.length === 0 && "Labels"}
          </button>
        </PopoverTrigger>
        <div className="flex min-w-0 [scrollbar-width:none] items-center gap-1.5 overflow-x-auto [&>button]:shrink-0">
          {assigned.map((label) => (
            <TaskLabelChip
              key={label.id}
              label={label}
              narrow
              open={open}
              onClick={() => onOpenChange(true)}
            />
          ))}
          {suggestions.map((label) => {
            const group = label.groupId === null ? undefined : labels.groups.get(label.groupId);
            const replacements =
              group?.selection === "one"
                ? assigned.filter((entry) => entry.groupId === group.id).map((entry) => entry.name)
                : [];
            const effect =
              replacements.length > 0
                ? "Replaces " + new Intl.ListFormat("en").format(replacements)
                : undefined;
            return (
              <button
                type="button"
                key={label.id}
                aria-label={["Add suggested label " + label.name, group?.name, effect]
                  .filter(Boolean)
                  .join(", ")}
                title={effect ?? group?.name}
                onClick={() => onToggle(label.id, true)}
                className={cn(
                  TASK_LABEL_CHIP_CLASS,
                  "h-6.5 shrink-0 cursor-pointer border-dashed outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset",
                )}
              >
                <Plus aria-hidden="true" className="size-3 flex-none" />
                <TaskLabelDot color={label.color} />
                <span className="truncate">{label.name}</span>
              </button>
            );
          })}
        </div>
      </div>
      <PopoverContent
        variant="bare"
        aria-label="Labels"
        side="bottom"
        align="start"
        sideOffset={8}
        className="task-label-picker-panel max-w-[calc(100dvw-2rem)]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        {open && (
          <TaskLabelPicker
            labels={labels.vocabulary.map(
              (label) => assigned.find(({ id }) => id === label.id) ?? label,
            )}
            groups={labels.groups}
            onAddStarterLabels={labels.addStarterLabels}
            assigned={assigned}
            inputRef={inputRef}
            getSuggestions={() => suggestions.map(({ id }) => id)}
            getRecent={labels.recent}
            onToggle={onToggle}
            onRestore={onRestore}
            onCreate={(name) => {
              if (assigned.length < TASK_LABEL_LIMIT) onToggle(labels.create(name), true);
            }}
            onEscape={() => onOpenChange(false)}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

export function useNewTaskLabels({
  labels,
  draft,
  parent,
  composingTitle,
  updateDraft,
}: {
  readonly labels: WorkspaceTaskLabels | undefined;
  readonly draft: NewTaskDraft;
  readonly parent: TaskRow | undefined;
  readonly composingTitle: boolean;
  readonly updateDraft: (patch: Partial<NewTaskDraft>) => void;
}) {
  const [suggestedIds, setSuggestedIds] = useState<readonly string[]>([]);
  const projectId = parent ? parent.projectId : draft.projectId;
  const parentId = parent?.id;
  const { title, labelIds: selectedIds } = draft;

  useEffect(() => {
    if (!labels || composingTitle || !title.trim()) return;
    const timer = window.setTimeout(() => {
      setSuggestedIds(
        labels.suggest({
          title,
          projectId,
          parentId,
          selectedIds: selectedIds?.map((id) => resolveTaskLabel(id, labels.byId)?.id ?? id),
        }),
      );
    }, 250);
    return () => window.clearTimeout(timer);
  }, [labels, title, composingTitle, projectId, parentId, selectedIds]);

  const assigned = labels ? resolveTaskLabels(selectedIds ?? [], labels.byId, labels.groups) : [];
  for (const [index, label] of assigned.entries()) {
    if (draft.restoreLabelIds?.includes(label.id)) assigned[index] = { ...label, archivedAt: null };
  }
  const assignedIds = new Set(assigned.map(({ id }) => id));

  function resolveActiveLabel(id: string) {
    const label = labels && resolveTaskLabel(id, labels.byId);
    return label && label.archivedAt === null ? label : undefined;
  }

  const suggestions = title.trim()
    ? [
        ...new Map(
          suggestedIds.flatMap((id) => {
            const label = resolveActiveLabel(id);
            const group = label?.groupId == null ? undefined : labels?.groups.get(label.groupId);
            const replaces =
              group?.selection === "one" && assigned.some((entry) => entry.groupId === group.id);
            return label &&
              !assignedIds.has(label.id) &&
              (assigned.length < TASK_LABEL_LIMIT || replaces)
              ? [[label.id, label] as const]
              : [];
          }),
        ).values(),
      ]
    : [];

  function toggleLabel(id: string, add: boolean, restore = false) {
    if (!labels) return;
    const { nextIds, unknownAdds } = planTaskLabelDiff(
      selectedIds ?? [],
      add ? { addLabelIds: [id] } : { removeLabelIds: [id] },
      labels.byId,
      labels.groups,
    );
    // A label created in this click is present in the replica on the next render.
    const labelIds = [...nextIds, ...unknownAdds];
    if (resolveTaskLabels(nextIds, labels.byId).length + unknownAdds.length <= TASK_LABEL_LIMIT) {
      const restoreLabelIds = (draft.restoreLabelIds ?? []).filter((selected) =>
        labelIds.includes(selected),
      );
      if (restore && labelIds.includes(id) && !restoreLabelIds.includes(id))
        restoreLabelIds.push(id);
      updateDraft({ labelIds, restoreLabelIds });
    }
  }
  return {
    assigned,
    suggestions,
    toggleLabel,
    restoreLabel: (label: TaskLabelRow) => toggleLabel(label.id, true, true),
    recordRecent: () => {
      if (!labels) return;
      labels.recordRecent(
        (selectedIds ?? []).toReversed().flatMap((id) => {
          const label = resolveActiveLabel(id);
          return label ? [label.id] : [];
        }),
      );
    },
    clearSuggestions: () => {
      setSuggestedIds([]);
    },
  };
}
