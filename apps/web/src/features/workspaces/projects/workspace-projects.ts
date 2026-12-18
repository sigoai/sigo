import { resolveTaskStatus } from "@sigo/tasks/contract";
import { useWorkspaceTasks, useWorkspaceTaskStatuses } from "@sigo/tasks/headless";
import {
  deleteProjectOptimistically,
  projectsCollectionDescriptor,
  restoreProjectOptimistically,
  updateProjectOptimistically,
} from "@sigo/workspaces/client";
import {
  canRestoreProject,
  deletedProjectMessage,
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
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const categoriesByProject = new Map<string, string[]>();
  for (const task of tasks) {
    if (!task.projectId || task.deletedAt !== null) continue;
    const category = resolveTaskStatus(task.statusId, statusById)?.category ?? "unstarted";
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
    if (!canMutate || !current) return false;
    if (!isActiveProject(current)) {
      showInfoToast(deletedProjectMessage(current));
      return false;
    }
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

export function useProjectLifecycleActions() {
  const { canMutate, currentAccountId, members, role, session, recordWorkspaceUndo } =
    useWorkspaceTasksSession();
  const actor = {
    accountId: currentAccountId,
    name: members.find(({ accountId }) => accountId === currentAccountId)?.name ?? null,
  };

  function deleteProject(id: string) {
    if (!canMutate) return;
    const handle = deleteProjectOptimistically(session, id, actor);
    if (!handle) return;
    void handle.confirmed.catch(() => undefined);
    recordWorkspaceUndo(handle.mutationId, `Deleted ${handle.project.name}`, () => {
      void restoreProjectOptimistically(session, id)?.confirmed.catch(() => undefined);
    });
  }

  function restoreProject(id: string) {
    const project = session.getCollection(projectsCollectionDescriptor).get(id);
    if (
      !canMutate ||
      !project ||
      !canRestoreProject({
        project,
        accountId: currentAccountId,
        role,
        now: Date.now(),
      })
    )
      return;
    const handle = restoreProjectOptimistically(session, id);
    if (!handle) return;
    void handle.confirmed.catch(() => undefined);
    recordWorkspaceUndo(handle.mutationId, `Restored ${handle.project.name}`, () => {
      void deleteProjectOptimistically(session, id, actor)?.confirmed.catch(() => undefined);
    });
  }

  function recordProjectCreation(mutationId: string, project: WorkspaceProject) {
    recordWorkspaceUndo(mutationId, `Created ${project.name}`, () => {
      void deleteProjectOptimistically(session, project.id, actor)?.confirmed.catch(
        () => undefined,
      );
    });
  }

  return { deleteProject, restoreProject, recordProjectCreation };
}
