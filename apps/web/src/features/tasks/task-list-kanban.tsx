import { ProjectTaskKanban, type ProjectTaskKanbanProps } from "./project-task-kanban.tsx";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import type { TaskLabelSection } from "./task-label-grouping.ts";
import { TaskLabelKanban } from "./task-label-kanban.tsx";

export function TaskListKanban({
  viewKey,
  groupKey,
  labelSections,
  scopeId,
  labels,
  ...props
}: ProjectTaskKanbanProps & {
  readonly viewKey: string;
  readonly groupKey: string;
  readonly labelSections: readonly TaskLabelSection[] | undefined;
  readonly scopeId: string | undefined;
  readonly labels: WorkspaceTaskLabels;
}) {
  if (labelSections)
    return (
      <TaskLabelKanban
        key={groupKey}
        sections={labelSections}
        scopeId={scopeId}
        labels={labels}
        {...props}
      />
    );
  return <ProjectTaskKanban key={viewKey} labels={labels} {...props} />;
}
