import type { TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";

import { formatTaskDetailDate } from "./task-detail-helpers.ts";
import { TaskProjectLabel, TaskProjectPicker } from "./task-project-picker.tsx";

export const WIDE_ROW_TRIGGER_CLASS =
  "-ml-2 inline-flex min-h-7 max-w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2 py-0.5 text-left text-body text-fg outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus";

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
}: {
  readonly task: TaskRow;
  readonly projects: readonly WorkspaceProject[];
  readonly project: WorkspaceProject | undefined;
  readonly parentIdentifier: string | null;
  readonly canMutate: boolean;
  readonly onChangeProject: (projectId: string | null) => void;
}) {
  if (canMutate && task.parentTaskId === null) {
    return (
      <TaskProjectPicker
        projects={projects}
        projectId={project?.id ?? null}
        onChange={onChangeProject}
      />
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
