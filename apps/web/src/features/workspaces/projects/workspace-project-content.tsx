import { findLinkedProject, projectLinkReference } from "@sigo/workspaces/contract";
import { useNavigate } from "@tanstack/react-router";
import { use, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { TabInFrontContext } from "../../desktop-host/page-on-screen.ts";
import { usePageLocation } from "../../shell/use-page-location.ts";
import { TaskUndoToast } from "../../tasks/task-undo-toast.tsx";
import {
  useWorkspaceSyncProblem,
  WorkspaceSyncProblem,
} from "../../tasks/workspace-sync-problem.tsx";
import {
  useOptionalWorkspaceTasksSession,
  useWorkspaceTasksSession,
} from "../../tasks/workspace-tasks-sync-context.tsx";
import { WorkspaceBarNewButton } from "../workspace-bar-new-button.tsx";
import { projectLink } from "../workspaces-links.ts";
import { WorkspacesLoading } from "../workspaces-status.tsx";
import { NewProject } from "./new-project.tsx";
import { ProjectDetail } from "./project-detail.tsx";
import { ProjectList } from "./project-list.tsx";
import {
  emptyProjectMetrics,
  isActiveProject,
  useProjectTaskMetrics,
  useWorkspaceProjects,
} from "./workspace-projects.ts";

export function WorkspaceNewProjectButton({ onClick }: { onClick: () => void }) {
  const context = useOptionalWorkspaceTasksSession();
  if (!context?.canMutate) return null;
  return <NewProjectBarAction onClick={onClick} />;
}

function NewProjectBarAction({ onClick }: { onClick: () => void }) {
  const { session, isHydrating } = useWorkspaceTasksSession();
  const { items } = useWorkspaceProjects(session);
  return !isHydrating && items.some(isActiveProject) ? (
    <WorkspaceBarNewButton noun="Project" onClick={onClick} data-new-project />
  ) : null;
}

interface WorkspaceProjectContentProps {
  readonly reference: string | undefined;
  readonly newOpen: boolean;
  readonly closeNew: () => void;
  readonly openNew: () => void;
}

export function WorkspaceProjectContent(props: WorkspaceProjectContentProps) {
  const context = useOptionalWorkspaceTasksSession();
  return context ? <LoadedProjects {...props} /> : <WorkspacesLoading />;
}

function LoadedProjects({ reference, newOpen, closeNew, openNew }: WorkspaceProjectContentProps) {
  const context = useWorkspaceTasksSession();
  const {
    workspace,
    session,
    canMutate,
    isHydrating,
    isFirstLoad,
    isOffline,
    toastNotice,
    undoLast,
    dismissToast,
  } = context;
  const syncProblem = useWorkspaceSyncProblem();
  const navigate = useNavigate();
  const returnFocus = useRef(false);
  const [newProjectId, setNewProjectId] = useState<string>();
  const nameFocused = useCallback(() => setNewProjectId(undefined), []);
  const { items } = useWorkspaceProjects(session);
  const active = items.filter(isActiveProject);
  const metrics = useProjectTaskMetrics(session);
  const project = reference ? findLinkedProject(items, reference) : undefined;
  usePageLocation(
    project ? `${project.name} - ${workspace.name}` : `Projects - ${workspace.name}`,
    project
      ? {
          kind: "workspace",
          workspaceId: workspace.id,
          page: { kind: "project", project: project.id },
        }
      : undefined,
  );
  const canonical = project ? projectLinkReference(project) : undefined;
  const waitingForConnection = isFirstLoad && isOffline;
  const loading = isHydrating || (isFirstLoad && !waitingForConnection);

  // The address of the window is the one of the tab in front.
  const inFront = use(TabInFrontContext);
  useEffect(() => {
    if (inFront && reference && canonical && canonical !== reference) {
      void navigate({ ...projectLink(workspace.address, canonical), replace: true, state: true });
    }
  }, [canonical, inFront, navigate, reference, workspace.address]);

  useLayoutEffect(() => {
    if (newOpen || !returnFocus.current) return;
    returnFocus.current = false;
    document.querySelector<HTMLButtonElement>("[data-new-project]")?.focus();
  }, [newOpen]);

  if (newOpen && canMutate && !reference) {
    return (
      <NewProject
        onClose={() => {
          returnFocus.current = true;
          closeNew();
        }}
        onCreate={(created) => {
          setNewProjectId(created.id);
          closeNew();
          void navigate(projectLink(workspace.address, created));
        }}
      />
    );
  }

  return (
    <>
      {reference && project && (
        <ProjectDetail
          key={project.id}
          onNameFocused={project.id === newProjectId ? nameFocused : undefined}
          project={project}
          projects={active}
          metrics={metrics.get(project.id) ?? emptyProjectMetrics}
        />
      )}
      {reference &&
        !project &&
        (loading ? (
          <WorkspacesLoading />
        ) : (
          <p role="status" className="m-5 text-fg-muted">
            {waitingForConnection
              ? "This Project will load when your connection is back."
              : "This Project is unavailable."}
          </p>
        ))}
      {!reference && active.length === 0 && loading && <WorkspacesLoading />}
      {!reference && active.length === 0 && waitingForConnection && (
        <p role="status" className="m-5 text-fg-muted">
          Projects will load when your connection is back.
        </p>
      )}
      {!reference && active.length === 0 && !loading && syncProblem && (
        <WorkspaceSyncProblem kind={syncProblem} />
      )}
      {!reference && ((!loading && !waitingForConnection && !syncProblem) || active.length > 0) && (
        <ProjectList
          projects={active}
          address={workspace.address}
          members={context.members}
          metrics={metrics}
          onNew={canMutate ? openNew : undefined}
        />
      )}
      {toastNotice && (!project || project.deletedAt !== null) && (
        <TaskUndoToast notice={toastNotice} onUndo={undoLast} onDismiss={dismissToast} />
      )}
    </>
  );
}
