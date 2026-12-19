import type { SubTaskProgress, TaskStatusRow } from "@sigo/tasks/contract";
import type { ComponentPropsWithRef } from "react";

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger, cn } from "../../ui/index.ts";
import { TaskStatusGlyph } from "./task-glyphs.tsx";

export function SubTaskProgressChip({
  progress,
  statuses,
  appearance = "chip",
  readOnly = false,
  className,
  ...buttonProps
}: Omit<ComponentPropsWithRef<"button">, "children"> & {
  readonly progress: SubTaskProgress | undefined;
  readonly statuses?: readonly TaskStatusRow[] | undefined;
  readonly appearance?: "chip" | "plain" | undefined;
  readonly readOnly?: boolean | undefined;
}) {
  if (!progress || progress.total === 0) return null;
  const { total, completed, started, counts, canceled } = progress;

  const contents = (
    <>
      <svg viewBox="0 0 16 16" aria-hidden="true" className="size-3 -rotate-90">
        <circle cx="8" cy="8" r="6" fill="none" className="stroke-fill-strong" strokeWidth="2" />
        {started > 0 && (
          <circle
            cx="8"
            cy="8"
            r="6"
            fill="none"
            className="stroke-accent/40"
            strokeWidth="2"
            pathLength={total}
            strokeDasharray={`${String(completed + started)} ${String(total)}`}
          />
        )}
        {completed > 0 && (
          <circle
            cx="8"
            cy="8"
            r="6"
            fill="none"
            className="stroke-accent"
            strokeWidth="2"
            pathLength={total}
            strokeDasharray={`${String(completed)} ${String(total)}`}
          />
        )}
      </svg>
      <span>
        {completed}/{total}
      </span>
    </>
  );
  const label = `${String(completed)}/${String(total)} sub-tasks completed`;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          {readOnly ? (
            <span
              role="img"
              aria-label={label}
              className={cn(
                "inline-flex items-center gap-1 text-label text-fg-muted tabular-nums",
                className,
              )}
            >
              {contents}
            </span>
          ) : (
            <button
              type="button"
              aria-label={label}
              {...buttonProps}
              className={cn(
                "inline-flex h-5 flex-none items-center gap-1 rounded-capsule bg-transparent text-label text-fg-muted tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                appearance === "plain" ? "border-0 px-0" : "border border-line-hair px-1.5",
                (buttonProps.onClick || buttonProps["aria-haspopup"]) && "cursor-pointer",
                className,
              )}
            >
              {contents}
            </button>
          )}
        </TooltipTrigger>
        <TooltipContent
          side="bottom"
          sideOffset={5}
          showArrow={false}
          className="border-line-overlay bg-surface-popover text-fg-on-popover"
        >
          <div className="grid gap-1">
            {counts.map(({ status, count }) => (
              <div key={status.id} className="flex items-center gap-1.5">
                <TaskStatusGlyph
                  status={status}
                  statuses={statuses ?? counts.map((entry) => entry.status)}
                  size="sm"
                />
                <span className="flex-1">{status.name}</span>
                <span>{count}</span>
              </div>
            ))}
            {canceled > 0 && (
              <div className="flex items-center gap-1.5">
                <TaskStatusGlyph category="canceled" size="sm" />
                <span className="flex-1">Canceled, not counted</span>
                <span>{canceled}</span>
              </div>
            )}
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
