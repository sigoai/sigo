import type { ManualOrderEdge } from "@sigo/tasks/contract";
import { Ellipsis, Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { ManualOrderMenuItems } from "./task-manual-order-menu.tsx";

export function TaskListRowMenu({
  identifier,
  onSelectRow,
  onDeleteTask,
  moveMenu,
  onMoveToEdge,
}: {
  identifier: string;
  onSelectRow: () => void;
  onDeleteTask: () => void;
  moveMenu?: ReactNode;
  onMoveToEdge: ((edge: ManualOrderEdge) => void) | undefined;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`More actions for ${identifier}`}
          onClick={(event) => {
            event.stopPropagation();
            onSelectRow();
          }}
          className="grid size-6 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-subtle opacity-0 transition-opacity outline-none group-hover:opacity-100 hover:bg-fill-regular hover:text-fg focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <Ellipsis aria-hidden="true" className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label={`Actions for ${identifier}`}>
        {moveMenu ?? (onMoveToEdge && <ManualOrderMenuItems onMove={onMoveToEdge} />)}
        <DropdownMenuItem
          className="flex items-center gap-2 text-danger focus:text-danger"
          onSelect={onDeleteTask}
        >
          <Trash2 aria-hidden="true" className="size-3.5" />
          <span>Delete Task</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
