import type { TaskRow } from "@sigo/tasks/contract";
import { useWorkspaceTasks } from "@sigo/tasks/headless";
import {
  deleteProjectOptimistically,
  projectOutcomesCollectionDescriptor,
  projectsCollectionDescriptor,
  restoreProjectOptimistically,
  updateProjectOptimistically,
} from "@sigo/workspaces/client";
import {
  canManageProject,
  canRestoreProject,
  deletedProjectMessage,
  updateProjectInputSchema,
  type UpdateProjectInput,
  type ProjectOutcome,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import {
  calculateProjectProgress,
  useWorkspaceSyncCollection,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/headless";

import {
  useWorkspaceTasksSession,
  type WorkspaceTasksContextValue,
} from "../../tasks/workspace-tasks-sync-context.tsx";

export function mayManageProject(
  project: WorkspaceProject,
  { canMutate, role, currentAccountId }: WorkspaceTasksContextValue,
): boolean {
  return canMutate && canManageProject({ project, accountId: currentAccountId, role });
}

export function isActiveProject(project: WorkspaceProject): boolean {
  return project.deletedAt === null;
}

export function useWorkspaceProjects(session: WorkspaceSyncSession) {
  return useWorkspaceSyncCollection(session, projectsCollectionDescriptor);
}

export function useProjectTaskMetrics(session: WorkspaceSyncSession) {
  const { items: tasks } = useWorkspaceTasks(session);
  const { items: outcomes } = useWorkspaceSyncCollection(
    session,
    projectOutcomesCollectionDescriptor,
  );
  const metrics = new Map<string, { tasks: TaskRow[]; outcomes: ProjectOutcome[] }>();
  for (const outcome of outcomes) {
    if (outcome.deletedAt !== null) continue;
    const current = metrics.get(outcome.projectId);
    if (current) current.outcomes.push(outcome);
    else metrics.set(outcome.projectId, { tasks: [], outcomes: [outcome] });
  }
  for (const task of tasks) {
    if (!task.projectId || task.deletedAt !== null) continue;
    const current = metrics.get(task.projectId);
    if (current) current.tasks.push(task);
    else metrics.set(task.projectId, { tasks: [task], outcomes: [] });
  }
  return new Map(
    Array.from(metrics, ([id, { tasks, outcomes }]) => [
      id,
      {
        taskCount: tasks.length,
        tasks,
        outcomes: outcomes.sort((a, b) =>
          a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : 0,
        ),
        progress: calculateProjectProgress(outcomes),
      },
    ]),
  );
}

export const emptyProjectMetrics = {
  taskCount: 0,
  tasks: [] as TaskRow[],
  outcomes: [] as ProjectOutcome[],
  progress: calculateProjectProgress([]),
};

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

export function projectGoalError(summary: string) {
  if (!summary) return;
  if (/[\p{Cc}\p{Cf}]/u.test(summary)) {
    return "Remove control or format characters, including those in joined emoji.";
  }
  if (!/[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(summary)) {
    return "Write a goal with visible characters.";
  }
  if ([...new Intl.Segmenter("en", { granularity: "sentence" }).segment(summary)].length > 2) {
    return "Keep the goal to two sentences.";
  }
}

export function useUpdateProject() {
  const context = useWorkspaceTasksSession();
  const { canMutate, session, recordWorkspaceUndo, showInfoToast } = context;
  return (id: string, patch: ProjectPatch): boolean => {
    const current = session.getCollection(projectsCollectionDescriptor).get(id);
    if (!canMutate || !current) return false;
    if (!isActiveProject(current)) {
      showInfoToast(deletedProjectMessage(current));
      return false;
    }
    if (
      (patch.status !== undefined || patch.leadAccountId !== undefined) &&
      !mayManageProject(current, context)
    ) {
      return false;
    }
    const goalError = patch.summary !== undefined && projectGoalError(patch.summary);
    if (goalError) {
      showInfoToast(goalError);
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
  const context = useWorkspaceTasksSession();
  const { canMutate, currentAccountId, members, role, session, recordWorkspaceUndo } = context;
  const actor = {
    accountId: currentAccountId,
    name: members.find(({ accountId }) => accountId === currentAccountId)?.name ?? null,
  };

  function deleteIfAllowed(id: string) {
    const project = session.getCollection(projectsCollectionDescriptor).get(id);
    if (!project || !mayManageProject(project, context)) return;
    return deleteProjectOptimistically(session, id, actor);
  }

  function deleteProject(id: string) {
    const handle = deleteIfAllowed(id);
    if (!handle) return;
    void handle.confirmed.catch(() => undefined);
    recordWorkspaceUndo(handle.mutationId, `Deleted ${handle.project.name}`, () => {
      void restoreIfAllowed(id)?.confirmed.catch(() => undefined);
    });
  }

  function restoreIfAllowed(id: string) {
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
    return restoreProjectOptimistically(session, id);
  }

  function restoreProject(id: string) {
    const handle = restoreIfAllowed(id);
    if (!handle) return;
    void handle.confirmed.catch(() => undefined);
    recordWorkspaceUndo(handle.mutationId, `Restored ${handle.project.name}`, () => {
      void deleteIfAllowed(id)?.confirmed.catch(() => undefined);
    });
  }

  function recordProjectCreation(mutationId: string, project: WorkspaceProject) {
    if (!mayManageProject(project, context)) return;
    recordWorkspaceUndo(mutationId, `Created ${project.name}`, () => {
      void deleteIfAllowed(project.id)?.confirmed.catch(() => undefined);
    });
  }

  return { deleteProject, restoreProject, recordProjectCreation };
}
