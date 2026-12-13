import type { WorkspaceProject } from "@sigo/workspaces/contract";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../../ui/index.ts";
import { useProjectLifecycleActions } from "./workspace-projects.ts";

export function ProjectDeleteDialog({
  project,
  taskCount,
  open,
  onOpenChange,
}: {
  project: WorkspaceProject;
  taskCount: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { deleteProject } = useProjectLifecycleActions();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="bg-surface-card sm:max-w-105">
        <AlertDialogHeader className="gap-3">
          <AlertDialogTitle>Delete {project.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            This Project has {taskCount} {taskCount === 1 ? "Task" : "Tasks"}. Its Tasks and
            Documents stay in the Workspace. You can restore the Project for 30 days.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => deleteProject(project.id)}>
            Delete Project
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
