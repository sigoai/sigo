import type {
  TaskBoardMovePlan,
  TaskBoardPosition,
  TaskRow,
  TaskStatusRow,
} from "@sigo/tasks/contract";
import { Ellipsis } from "lucide-react";

import {
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../../ui/dropdown-menu.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { BoardColumnHeading } from "./task-board-column.tsx";
import type { TaskBoardColumn } from "./task-board-projection.ts";
import type { MoveTaskToEdge } from "./task-manual-order.ts";

export function TaskMoveMenuItems({
  task,
  column,
  columns,
  statuses,
  memberNameById,
  plan,
  onMove,
  onMoveToEdge,
}: TaskMoveMenuProps) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>Move to…</DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent
          aria-label="Move to"
          className="max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto"
        >
          {columns.map((target) => {
            const current = target.id === column.id;
            const result = plan(target);
            return (
              <DropdownMenuItem
                key={target.id}
                disabled={current || !result.allowed || !result.positions.length}
                title={result.allowed ? undefined : result.reason}
                onSelect={() => {
                  if (result.allowed && result.positions.length) onMove?.(result.positions);
                }}
              >
                <BoardColumnHeading
                  column={target}
                  statuses={statuses}
                  memberNameById={memberNameById}
                />
                {target.laneName && (
                  <span className="text-label text-fg-subtle">{target.laneName}</span>
                )}
                {current && <DropdownMenuShortcut>Current</DropdownMenuShortcut>}
              </DropdownMenuItem>
            );
          })}
          {onMoveToEdge && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => onMoveToEdge(column.tasks, task.id, "top")}>
                Move to top <DropdownMenuShortcut>⌥⇧↑</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onMoveToEdge(column.tasks, task.id, "bottom")}>
                Move to bottom <DropdownMenuShortcut>⌥⇧↓</DropdownMenuShortcut>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
}

export interface TaskMoveMenuProps {
  task: TaskRow;
  column: TaskBoardColumn;
  columns: readonly TaskBoardColumn[];
  statuses: readonly TaskStatusRow[];
  memberNameById: ReadonlyMap<string, string>;
  plan: (target: TaskBoardColumn) => TaskBoardMovePlan;
  onMove?: ((positions: readonly TaskBoardPosition[]) => void) | undefined;
  onMoveToEdge: MoveTaskToEdge | undefined;
}

export function BoardCardMoveMenu(props: TaskMoveMenuProps) {
  const { task, column } = props;
  const labels = column.group.dimension.startsWith("label");
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={labels ? `Move ${task.title} to another label column` : `Move ${task.title}`}
          className="relative z-10 grid size-5 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-muted opacity-0 transition-opacity outline-none group-focus-within/card:opacity-100 group-hover/card:opacity-100 hover:bg-fill-regular focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:opacity-100 pointer-coarse:opacity-100"
        >
          <Ellipsis aria-hidden="true" className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label="Task actions">
        <TaskMoveMenuItems {...props} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
