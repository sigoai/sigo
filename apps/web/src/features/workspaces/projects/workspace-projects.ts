import { useWorkspaceTasks, useWorkspaceTaskStatuses } from "@sigo/tasks/headless";
import { projectsCollectionDescriptor, updateProjectOptimistically } from "@sigo/workspaces/client";
import {
  updateProjectInputSchema,
  type UpdateProjectInput,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import {
  calculateProjectProgress,
  useWorkspaceSyncCollection,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/headless";

import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";

export function isActiveProject(project: WorkspaceProject): boolean {
  return project.deletedAt === null;
}

export function useWorkspaceProjects(session: WorkspaceSyncSession) {
  return useWorkspaceSyncCollection(session, projectsCollectionDescriptor);
}

export function useProjectTaskMetrics(session: WorkspaceSyncSession) {
  const { items: tasks } = useWorkspaceTasks(session);
  const { items: statuses } = useWorkspaceTaskStatuses(session);
  const categories = new Map(statuses.map(({ id, category }) => [id, category]));
  const categoriesByProject = new Map<string, string[]>();
  for (const task of tasks) {
    if (!task.projectId || task.deletedAt !== null) continue;
    const category = categories.get(task.statusId) ?? "unstarted";
    const entries = categoriesByProject.get(task.projectId);
    if (entries) entries.push(category);
    else categoriesByProject.set(task.projectId, [category]);
  }
  return new Map(
    Array.from(categoriesByProject, ([id, entries]) => [
      id,
      { taskCount: entries.length, progress: calculateProjectProgress(entries) },
    ]),
  );
}

export const emptyProjectMetrics = { taskCount: 0, progress: calculateProjectProgress([]) };

export type ProjectPatch = Omit<UpdateProjectInput, "id">;

function projectRevertPatch(project: WorkspaceProject, patch: ProjectPatch): UpdateProjectInput {
  return {
    id: project.id,
    ...(patch.name !== undefined && { name: project.name }),
    ...(patch.summary !== undefined && { summary: project.summary }),
    ...(patch.icon !== undefined && { icon: project.icon }),
    ...(patch.color !== undefined && { color: project.color }),
    ...(patch.status !== undefined && { status: project.status }),
    ...(patch.leadAccountId !== undefined && { leadAccountId: project.leadAccountId }),
    ...(patch.targetDate !== undefined && { targetDate: project.targetDate }),
    ...(patch.repositories !== undefined && { repositories: project.repositories }),
  };
}

export function useUpdateProject() {
  const { canMutate, session, recordWorkspaceUndo, showInfoToast } = useWorkspaceTasksSession();
  return (id: string, patch: ProjectPatch): boolean => {
    const current = session.getCollection(projectsCollectionDescriptor).get(id);
    if (!canMutate || !current || !isActiveProject(current)) return false;
    const parsed = updateProjectInputSchema.safeParse({ id, ...patch });
    if (!parsed.success) {
      showInfoToast("Enter valid Project fields.");
      return false;
    }
    const handle = updateProjectOptimistically(session, parsed.data);
    if (!handle) return false;
    void handle.confirmed.catch(() => undefined);
    const revert = projectRevertPatch(current, parsed.data);
    recordWorkspaceUndo(handle.mutationId, `Updated ${handle.project.name}`, () => {
      void updateProjectOptimistically(session, revert)?.confirmed.catch(() => undefined);
    });
    return true;
  };
}
