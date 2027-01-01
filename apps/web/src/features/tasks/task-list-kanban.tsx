import type { ProjectTaskKanbanProps } from "./project-task-kanban-props.ts";
import { ProjectTaskKanban } from "./project-task-kanban.tsx";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";

export function TaskListKanban({
  viewKey,
  groupKey,
  labels,
  ...props
}: ProjectTaskKanbanProps & {
  readonly viewKey: string;
  readonly groupKey: string;
  readonly labels: WorkspaceTaskLabels;
}) {
  return <ProjectTaskKanban key={JSON.stringify([viewKey, groupKey])} labels={labels} {...props} />;
}
