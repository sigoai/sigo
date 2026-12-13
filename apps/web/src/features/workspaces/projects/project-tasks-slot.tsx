import { useNavigate } from "@tanstack/react-router";

import { TaskListView } from "../../tasks/task-list-view.tsx";
import { WorkspaceTaskCapture } from "../../tasks/workspace-task-bar-controls.tsx";
import { taskLink } from "../workspaces-links.ts";
import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";

export function ProjectTasksSlot({ project, workspaceContext }: ProjectDetailSlotProps) {
  const navigate = useNavigate();
  const { workspace } = workspaceContext;
  return (
    <>
      <TaskListView
        fixedProjectId={project.id}
        onOpenTask={(task) => void navigate(taskLink(workspace.id, task.identifier ?? task.id))}
      />
      <WorkspaceTaskCapture />
    </>
  );
}
