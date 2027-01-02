import type { TaskRow } from "@sigo/tasks/contract";
import { useRef } from "react";

import { cn } from "../../../ui/index.ts";
import { assigneeName } from "../../tasks/task-detail-helpers.ts";
import { TaskAssigneeAvatar, TaskStatusGlyph } from "../../tasks/task-glyphs.tsx";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";
import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";
import type { ProjectTask } from "./project-outcome-groups.ts";
import { ProjectTaskMenu } from "./project-outcome-menu.tsx";

export function taskRow(id: string) {
  return "task:" + id;
}
export const rowClass =
  "flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-inner text-left focus-visible:ring-2 focus-visible:ring-line-focus";

export function TaskLine({
  row,
  open,
  quiet,
  tabIndex,
  outcomes,
}: {
  row: ProjectTask;
  open: (task: TaskRow, source: HTMLElement) => void;
  quiet: boolean;
  tabIndex: number;
  outcomes: ProjectDetailSlotProps["metrics"]["outcomes"];
}) {
  const { canMutate, members } = useWorkspaceTasksSession();
  const { task, status, depth } = row;
  const trigger = useRef<HTMLButtonElement>(null);
  const name = assigneeName(
    task.assignee,
    new Map(members.map((member) => [member.accountId, member.name])),
  );
  return (
    <div className="group flex min-w-0 items-center gap-1 rounded-inner hover:bg-fill-faint">
      <button
        type="button"
        ref={trigger}
        data-project-row={taskRow(task.id)}
        tabIndex={tabIndex}
        className={cn(
          rowClass,
          "text-body-lg",
          status?.category === "started" ? "text-fg" : "text-fg-muted",
        )}
        onClick={(event) => open(task, event.currentTarget)}
      >
        {depth > 0 && <span className="w-2 shrink-0" aria-hidden="true" />}
        <TaskStatusGlyph status={status} size="sm" />
        <span className="min-w-0 flex-1 truncate">{task.title}</span>
      </button>
      {!quiet && (
        <span className="flex shrink-0 items-center gap-2.5 text-label text-fg-muted">
          {name || task.work || status?.category === "started" ? status?.name : "Unassigned"}
          {name && <TaskAssigneeAvatar name={name} size="sm" />}
        </span>
      )}
      {canMutate && (
        <ProjectTaskMenu
          task={task}
          outcomes={outcomes}
          open={() => {
            if (trigger.current) open(task, trigger.current);
          }}
        />
      )}
    </div>
  );
}
