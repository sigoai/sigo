import type { TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { Folder } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { ProjectIcon } from "../workspaces/projects/project-visuals.tsx";
import { formatTaskDetailDate } from "./task-detail-helpers.ts";
import { TaskProjectLabel, TaskProjectPicker } from "./task-project-picker.tsx";

export const WIDE_ROW_VALUE_CLASS =
  "inline-flex min-h-7 max-w-full items-center gap-1 rounded-inner px-1.5 text-left text-body text-fg";
export const WIDE_ROW_TRIGGER_CLASS = cn(
  WIDE_ROW_VALUE_CLASS,
  "cursor-pointer border-0 bg-transparent outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus",
);

export function DetailPropertyRow({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-h-8 items-start">
      <span className="w-18 flex-none text-label leading-7 text-fg-subtle">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function DetailPropertyValue({
  glyph,
  children,
  subdued,
}: {
  readonly glyph: ReactNode;
  readonly children: ReactNode;
  readonly subdued?: boolean;
}) {
  return (
    <>
      <span aria-hidden="true" className="grid size-5 flex-none place-items-center">
        {glyph}
      </span>
      <span className={cn("truncate", subdued && "text-fg-subtle")}>{children}</span>
    </>
  );
}

export const NARROW_CHIP_CLASS =
  "inline-flex h-6.5 max-w-70 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-regular pr-2.5 pl-2 text-label text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus";

export function resolveCreatorLabel(
  task: TaskRow,
  members: readonly WorkspaceMember[],
  creatorFallbackName: string | undefined,
): string {
  const datePart = formatTaskDetailDate(task.createdAt);
  if (!task.createdBy) return datePart;
  const active = members.find((member) => member.accountId === task.createdBy);
  if (active) return `${datePart} by ${active.name}`;
  if (members.length > 0) {
    return creatorFallbackName
      ? `${datePart} by ${creatorFallbackName} (Former member)`
      : `${datePart} by Former member`;
  }
  return creatorFallbackName ? `${datePart} by ${creatorFallbackName}` : datePart;
}

export function DetailProjectProperty({
  task,
  projects,
  project,
  parentIdentifier,
  canMutate,
  onChangeProject,
  wide = false,
}: {
  readonly task: TaskRow;
  readonly projects: readonly WorkspaceProject[];
  readonly project: WorkspaceProject | undefined;
  readonly parentIdentifier: string | null;
  readonly canMutate: boolean;
  readonly onChangeProject: (projectId: string | null) => void;
  readonly wide?: boolean;
}) {
  const value = (
    <DetailPropertyValue
      glyph={
        project ? (
          <ProjectIcon icon={project.icon} color={project.color} className="size-4" />
        ) : (
          <Folder className="size-3.5 text-fg-subtle" />
        )
      }
      subdued={!project}
    >
      {project?.name ?? "No Project"}
    </DetailPropertyValue>
  );
  if (canMutate && task.parentTaskId === null) {
    return (
      <TaskProjectPicker
        projects={projects}
        projectId={project?.id ?? null}
        onChange={onChangeProject}
        className={wide ? undefined : NARROW_CHIP_CLASS}
        trigger={
          wide ? (
            <button
              type="button"
              aria-label={project ? `Project: ${project.name}` : "Project"}
              className={WIDE_ROW_TRIGGER_CLASS}
            >
              {value}
            </button>
          ) : undefined
        }
      />
    );
  }
  if (wide) {
    return (
      <span className="flex min-w-0 flex-col items-start">
        <span className={WIDE_ROW_VALUE_CLASS}>{value}</span>
        {task.parentTaskId !== null && (
          <span className="pl-7.5 text-label text-fg-subtle">
            Follows {parentIdentifier ?? "parent Task"}
          </span>
        )}
      </span>
    );
  }
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 text-label text-fg-muted">
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <TaskProjectLabel project={project} />
      </span>
      {task.parentTaskId !== null && (
        <span className="text-fg-subtle">Follows {parentIdentifier ?? "parent Task"}</span>
      )}
    </span>
  );
}
