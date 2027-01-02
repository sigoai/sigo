import {
  resolveTaskStatus,
  type SubTaskProgress,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { Ellipsis } from "lucide-react";
import { Fragment } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { SubTaskProgressChip } from "./sub-task-progress-chip.tsx";
import { TaskStatusGlyph } from "./task-glyphs.tsx";

const LINK_CLASS =
  "flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-transparent px-1.75 text-left text-body text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus";

/** Each Task above this one by its number. Its title is on the page of the sub-task, and in the tooltip. */
export function TaskAncestorBreadcrumbs({
  ancestors,
  foldMiddle,
  onOpenTask,
}: {
  readonly ancestors: readonly TaskRow[];
  readonly foldMiddle: boolean;
  readonly onOpenTask: (task: TaskRow) => void;
}) {
  const root = ancestors[0];
  const parent = ancestors.at(-1);
  const folded = foldMiddle && ancestors.length > 2 ? ancestors.slice(1, -1) : [];
  const visible = root && parent && folded.length > 0 ? [root, parent] : ancestors;

  return visible.map((ancestor) => (
    <Fragment key={ancestor.id}>
      <span aria-hidden="true">/</span>
      {ancestor === parent && folded.length > 0 && (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="Show ancestors" className={LINK_CLASS}>
                <Ellipsis aria-hidden="true" className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" aria-label="Ancestors">
              {folded.map((task) => (
                <DropdownMenuItem key={task.id} onSelect={() => onOpenTask(task)}>
                  {task.identifier && (
                    <span className="flex-none text-fg-subtle tabular-nums">{task.identifier}</span>
                  )}
                  <span className="truncate">{task.title}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <span aria-hidden="true">/</span>
        </>
      )}
      <button
        type="button"
        {...(ancestor.identifier && {
          "aria-label": `${ancestor.identifier} ${ancestor.title}`,
          title: ancestor.title,
        })}
        className={cn(LINK_CLASS, "tabular-nums", ancestor.identifier && "flex-none")}
        onClick={() => onOpenTask(ancestor)}
      >
        {ancestor.identifier ?? <span className="truncate">{ancestor.title}</span>}
      </button>
    </Fragment>
  ));
}

export function TaskParentLine({
  parent,
  taskId,
  siblings,
  statuses,
  progress,
  onOpenTask,
}: {
  readonly parent: TaskRow;
  readonly taskId: string;
  readonly siblings: readonly TaskRow[];
  readonly statuses: readonly TaskStatusRow[];
  readonly progress: SubTaskProgress | undefined;
  readonly onOpenTask: (task: TaskRow) => void;
}) {
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  return (
    <div className="mt-1 -ml-1.75 flex min-w-0 items-center gap-1 text-fg-muted">
      <button type="button" onClick={() => onOpenTask(parent)} className={LINK_CLASS}>
        <span className="flex-none text-fg-subtle">Sub-task of </span>
        <span className="truncate">{parent.title}</span>
      </button>
      {progress && progress.total > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SubTaskProgressChip
              progress={progress}
              statuses={statuses}
              aria-label={`${String(progress.completed)}/${String(progress.total)} sub-tasks completed. Show siblings`}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            aria-label="Siblings"
            className="max-h-80 max-w-80 overflow-y-auto"
          >
            {siblings.map((sibling) => (
              <DropdownMenuItem
                key={sibling.id}
                onSelect={() => onOpenTask(sibling)}
                aria-current={sibling.id === taskId ? "page" : undefined}
                selected={sibling.id === taskId}
              >
                <TaskStatusGlyph
                  status={resolveTaskStatus(sibling.statusId, statusById)}
                  statuses={statuses}
                  size="sm"
                />
                <span className="flex-none text-fg-subtle tabular-nums">
                  {sibling.identifier ?? "New"}
                </span>
                <span className="truncate">{sibling.title}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
