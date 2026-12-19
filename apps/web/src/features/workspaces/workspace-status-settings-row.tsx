import type { TaskStatusColor, TaskStatusRow } from "@sigo/tasks/contract";
import { Link } from "@tanstack/react-router";
import { Ellipsis } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../ui/index.ts";
import { useReorderRow } from "../../ui/use-row-reordering.ts";
import { TaskStatusGlyph } from "../tasks/index.ts";
import { labelColorName } from "./workspace-label-editor.tsx";
import { StatusColorPalette } from "./workspace-status-editor.tsx";
import { workspaceStatusTasksLink } from "./workspaces-links.ts";

const CELL_BUTTON =
  "min-w-0 cursor-pointer truncate rounded-row px-1 text-left outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus";

function DragHandle({
  handleRef,
  onKeyDown,
  onBlur,
}: {
  readonly handleRef: (element: HTMLButtonElement | null) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  readonly onBlur: () => void;
}) {
  return (
    <button
      type="button"
      aria-label="Drag to reorder"
      aria-keyshortcuts="Space ArrowUp ArrowDown Enter Escape"
      data-drag-handle
      ref={handleRef}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      className="grid h-3.5 w-2.5 flex-none cursor-grab place-items-center border-0 bg-transparent p-0 text-fg-subtle outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <svg width="10" height="14" viewBox="0 0 10 14" aria-hidden="true" className="flex-none">
        <g fill="currentColor" opacity="0.7">
          <circle cx="3" cy="3" r="1.1" />
          <circle cx="7" cy="3" r="1.1" />
          <circle cx="3" cy="7" r="1.1" />
          <circle cx="7" cy="7" r="1.1" />
          <circle cx="3" cy="11" r="1.1" />
          <circle cx="7" cy="11" r="1.1" />
        </g>
      </svg>
    </button>
  );
}

export interface WorkspaceStatusSettingsRowModel {
  readonly status: TaskStatusRow;
  readonly statuses: readonly TaskStatusRow[];
  readonly count: number;
  readonly workspaceId: string;
  readonly rolesText: string;
}

export interface WorkspaceStatusSettingsRowState {
  readonly colorOpen: boolean;
  readonly deleteOpen: boolean;
  readonly deleteBlockedReason?: string | undefined;
  readonly keyboardLifted: boolean;
  readonly dropPosition?: "before" | "after" | undefined;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
}

export interface WorkspaceStatusSettingsRowActions {
  readonly onColorOpen: (open: boolean) => void;
  readonly onColor: (color: TaskStatusColor) => void;
  readonly onEdit: (focusDescription: boolean) => void;
  readonly onMove: (direction: "up" | "down") => void;
  readonly onDelete: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  readonly onBlur: () => void;
}

export function WorkspaceStatusSettingsRow({
  model,
  state,
  actions,
  deletePicker,
}: {
  readonly model: WorkspaceStatusSettingsRowModel;
  readonly state: WorkspaceStatusSettingsRowState;
  readonly actions: WorkspaceStatusSettingsRowActions;
  readonly deletePicker?: ReactNode | undefined;
}) {
  const { status, statuses, count, workspaceId, rolesText } = model;
  const {
    colorOpen,
    deleteOpen,
    deleteBlockedReason,
    keyboardLifted,
    dropPosition,
    canMoveUp,
    canMoveDown,
  } = state;
  const { onColorOpen, onColor, onEdit, onMove, onDelete, onKeyDown, onBlur } = actions;
  const [menuOpen, setMenuOpen] = useState(false);
  const deleteSelectedRef = useRef(false);
  const blockedNoteId = useId();
  const colorName = labelColorName(status.color);
  const taskLabel = count === 1 ? "Task" : "Tasks";
  const ariaLabel = `${status.name}, ${colorName}${rolesText ? `, ${rolesText}` : ""}, ${String(count)} ${taskLabel}`;
  const { ref: dragRef, handleRef, isDragSource } = useReorderRow(status.id, false);
  return (
    <li
      ref={dragRef}
      aria-label={ariaLabel}
      className="relative"
      data-dragging={isDragSource || keyboardLifted || undefined}
      data-keyboard-dragging={keyboardLifted || undefined}
      data-drop-position={dropPosition}
    >
      {dropPosition && (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute right-1 left-1 z-10 h-0.5 rounded-capsule bg-accent",
            dropPosition === "before" ? "-top-0.25" : "-bottom-0.25",
          )}
        />
      )}
      <div
        data-slot="workspace-status-row"
        className={cn(
          "flex min-h-8.5 items-center gap-2.5 rounded-row px-1 py-0.5",
          (colorOpen || menuOpen || deleteOpen) && "bg-fill-hover",
          isDragSource && "opacity-25",
          keyboardLifted && "bg-fill-regular shadow-overlay",
        )}
      >
        <DragHandle handleRef={handleRef} onKeyDown={onKeyDown} onBlur={onBlur} />
        <Popover open={colorOpen} onOpenChange={onColorOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="small"
              iconOnly
              aria-label={`Color of ${status.name}: ${colorName}`}
              aria-haspopup="dialog"
              className="size-5.5 flex-none text-fg data-[state=open]:bg-fill-selected"
            >
              <TaskStatusGlyph status={status} statuses={statuses} />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            aria-label={`Color of ${status.name}`}
            className="w-auto p-2"
          >
            <StatusColorPalette
              grid
              category={status.category}
              color={status.color}
              onChange={(color) => {
                onColorOpen(false);
                onColor(color);
              }}
            />
          </PopoverContent>
        </Popover>
        <button
          type="button"
          title={status.name}
          onClick={() => onEdit(false)}
          className={cn(CELL_BUTTON, "w-35 flex-none truncate font-medium")}
        >
          {status.name}
        </button>
        <button
          type="button"
          title={status.description || "Add when to use it"}
          onClick={() => onEdit(true)}
          className={cn(
            CELL_BUTTON,
            "min-w-0 flex-1 truncate text-label",
            status.description ? "text-fg-muted" : "text-fg-subtle",
          )}
        >
          {status.description || "Add when to use it"}
        </button>
        <span
          className="max-w-37.5 flex-none truncate text-label text-fg-subtle max-sm:hidden"
          title={rolesText || undefined}
        >
          {rolesText}
        </span>
        <Link
          {...workspaceStatusTasksLink(workspaceId, status.id)}
          aria-label={`${String(count)} ${taskLabel} in ${status.name}, open in All tasks`}
          className="w-14.5 flex-none rounded-row text-right text-label text-fg-muted tabular-nums outline-none hover:underline focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          {String(count)}
        </Link>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="small"
              iconOnly
              aria-label={`Actions for ${status.name}`}
              aria-haspopup="menu"
              className="size-6.5 flex-none text-fg-subtle data-[state=open]:bg-fill-selected"
            >
              <Ellipsis aria-hidden="true" className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            aria-label={`Actions for ${status.name}`}
            className="w-62"
            onCloseAutoFocus={(event) => {
              if (!deleteSelectedRef.current) return;
              deleteSelectedRef.current = false;
              event.preventDefault();
            }}
          >
            <DropdownMenuItem onSelect={() => onEdit(false)}>Rename</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onEdit(true)}>Edit description</DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Change color</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-auto p-2">
                <StatusColorPalette
                  grid
                  category={status.category}
                  color={status.color}
                  onChange={(color) => {
                    setMenuOpen(false);
                    onColor(color);
                  }}
                />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={!canMoveUp} onSelect={() => onMove("up")}>
              Move up
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!canMoveDown} onSelect={() => onMove("down")}>
              Move down
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={deleteBlockedReason !== undefined}
              variant={deleteBlockedReason === undefined ? "destructive" : "default"}
              title={deleteBlockedReason}
              aria-describedby={deleteBlockedReason !== undefined ? blockedNoteId : undefined}
              className={cn(deleteBlockedReason !== undefined && "text-fg-subtle")}
              onSelect={() => {
                deleteSelectedRef.current = true;
                onDelete();
              }}
            >
              Delete…
            </DropdownMenuItem>
            {deleteBlockedReason !== undefined && (
              <p
                id={blockedNoteId}
                className="mx-0 mt-1 border-t border-line-overlay px-2.5 pt-2 pb-1.5 text-label leading-4 text-fg-muted"
              >
                {deleteBlockedReason}
              </p>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {deletePicker}
    </li>
  );
}
