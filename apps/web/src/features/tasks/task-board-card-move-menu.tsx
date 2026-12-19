import type { TaskBoardMovePlan, TaskBoardPosition, TaskRow } from "@sigo/tasks/contract";
import { Ellipsis } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import type { TaskBoardColumn } from "./task-board-projection.ts";
import type { MoveTaskToEdge } from "./task-manual-order.ts";

export function BoardCardMoveMenu({
  task,
  column,
  columns,
  plan,
  onMove,
  onMoveToEdge,
}: {
  task: TaskRow;
  column: TaskBoardColumn;
  columns: readonly TaskBoardColumn[];
  plan: (target: TaskBoardColumn) => TaskBoardMovePlan;
  onMove?: ((positions: readonly TaskBoardPosition[]) => void) | undefined;
  onMoveToEdge: MoveTaskToEdge | undefined;
}) {
  const labels = column.group.dimension.startsWith("label");
  if (!labels && !onMoveToEdge) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={labels ? `Move ${task.title} to another label column` : `Move ${task.title}`}
          className="relative z-10 grid size-5 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <Ellipsis aria-hidden="true" className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label="Move to">
        {labels &&
          columns.map((target) => {
            const result = plan(target);
            const preview = result.allowed ? result.lines[0] : undefined;
            return target.id !== column.id && preview ? (
              <DropdownMenuItem
                key={target.id}
                onSelect={() =>
                  result.allowed && result.positions.length && onMove?.(result.positions)
                }
              >
                {preview}
              </DropdownMenuItem>
            ) : null;
          })}
        {onMoveToEdge && (
          <DropdownMenuItem onSelect={() => onMoveToEdge(column.tasks, task.id, "top")}>
            Move to top
          </DropdownMenuItem>
        )}
        {onMoveToEdge && (
          <DropdownMenuItem onSelect={() => onMoveToEdge(column.tasks, task.id, "bottom")}>
            Move to bottom
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
