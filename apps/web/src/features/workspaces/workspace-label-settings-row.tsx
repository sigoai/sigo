import type { TaskLabelColor, TaskLabelRow } from "@sigo/tasks/contract";
import { Link } from "@tanstack/react-router";
import { Ellipsis } from "lucide-react";
import type { ReactNode } from "react";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../ui/index.ts";
import { formatTaskDetailDate, TaskLabelDot } from "../tasks/index.ts";
import { LabelColorPalette, labelColorName } from "./workspace-label-editor.tsx";
import { workspaceLabelTasksLink } from "./workspaces-links.ts";

const CELL_BUTTON =
  "min-w-0 cursor-pointer truncate rounded-row px-1 text-left outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus";
export const ROW_GRID =
  "grid grid-cols-[1.5rem_minmax(3.5rem,9.25rem)_minmax(0,1fr)_2.75rem_4.875rem_1.625rem] items-center gap-2 px-1 sm:gap-3 max-sm:grid-cols-[1.5rem_minmax(0,1fr)_2.75rem_4.875rem_1.625rem]";
const MEMBER_DATE = "truncate text-label text-fg-subtle";

export function WorkspaceLabelSettingsRow({
  label,
  workspaceId,
  count,
  author,
  colorOpen,
  onColorOpen,
  onColor,
  onEdit,
  menuItems,
}: {
  readonly label: TaskLabelRow;
  readonly workspaceId: string;
  readonly count: number;
  readonly author: string | undefined;
  readonly colorOpen: boolean;
  readonly onColorOpen: (open: boolean) => void;
  readonly onColor: (color: TaskLabelColor) => void;
  readonly onEdit: (focusDescription: boolean) => void;
  readonly menuItems: ReactNode;
}) {
  return (
    <div className={cn(ROW_GRID, "min-h-9 rounded-row hover:bg-fill-faint")}>
      <Popover open={colorOpen} onOpenChange={onColorOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="small"
            iconOnly
            aria-label={`Color of ${label.name}: ${labelColorName(label.color)}`}
            className="size-6"
          >
            <TaskLabelDot color={label.color} />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" aria-label={`Color of ${label.name}`} className="w-auto p-2">
          <LabelColorPalette
            grid
            color={label.color}
            onChange={(color) => {
              onColorOpen(false);
              onColor(color);
            }}
          />
        </PopoverContent>
      </Popover>
      <button
        type="button"
        title={label.name}
        onClick={() => onEdit(false)}
        className={cn(CELL_BUTTON, "font-medium")}
      >
        {label.name}
      </button>
      <button
        type="button"
        title={label.description || "Add when to use it"}
        onClick={() => onEdit(true)}
        className={cn(
          CELL_BUTTON,
          "text-label text-fg-muted",
          !label.description && "text-fg-subtle",
          "max-sm:col-span-full max-sm:row-start-2 max-sm:pl-9",
        )}
      >
        {label.description || "Add when to use it"}
      </button>
      <Link
        {...workspaceLabelTasksLink(workspaceId, label.id)}
        aria-label={`${count} ${count === 1 ? "Task" : "Tasks"} with ${label.name}`}
        className="rounded-row text-right text-label text-fg-muted tabular-nums outline-none hover:underline focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        {count}
      </Link>
      <time
        dateTime={new Date(label.updatedAt).toISOString()}
        title={new Date(label.updatedAt).toLocaleString()}
        className={MEMBER_DATE}
      >
        {author && author + ", "}
        {formatTaskDetailDate(label.updatedAt)}
      </time>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="small"
            iconOnly
            aria-label={`Actions for ${label.name}`}
            className="size-6"
          >
            <Ellipsis aria-hidden="true" className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onEdit(false)}>Rename</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onColorOpen(true)}>Change color</DropdownMenuItem>
          {menuItems}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
