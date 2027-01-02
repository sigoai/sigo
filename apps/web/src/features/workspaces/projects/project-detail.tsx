import { useWorkspaceTasks } from "@sigo/tasks/headless";
import {
  UPDATE_OUTCOME_MUTATION,
  updateOutcomeInputSchema,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, X } from "lucide-react";
import { use, useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { Button, Card, cn } from "../../../ui/index.ts";
import { NewBotContext } from "../../bots/new-bot-context.ts";
import { TaskDetailCollabShell } from "../../tasks/task-detail-collab-shell.tsx";
import { isEditableShortcutTarget, isTaskComposingKey } from "../../tasks/task-undo-stack.ts";
import { TaskUndoToast } from "../../tasks/task-undo-toast.tsx";
import { WorkspaceTaskCapture } from "../../tasks/workspace-task-bar-controls.tsx";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";
import { projectLink, projectsLink, workspacesLink } from "../workspaces-links.ts";
import { ProjectActivity } from "./project-activity.tsx";
import { ProjectDecisions } from "./project-decisions.tsx";
import { ProjectDeletedSlot } from "./project-deleted-slot.tsx";
import { ProjectDetailActions, ProjectProperties } from "./project-detail-parts.tsx";
import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";
import { ProjectDocumentsSlot, useProjectDocuments } from "./project-documents-slot.tsx";
import { ProjectOutcomes, outcomeRow } from "./project-outcomes.tsx";
import { ProjectAppearancePicker } from "./project-pickers.tsx";
import { ProjectDraft, ProjectTextField } from "./project-text-field.tsx";
import { ProjectIcon } from "./project-visuals.tsx";
import { useProjectOutcomes } from "./use-project-outcomes.ts";
import {
  mayManageProject,
  useUpdateProject,
  type emptyProjectMetrics,
} from "./workspace-projects.ts";

type Panel = "About" | "Activity" | "Task";

export function ProjectDetail({
  project,
  projects,
  metrics,
  onNameFocused,
}: {
  project: WorkspaceProject;
  projects: readonly WorkspaceProject[];
  metrics: typeof emptyProjectMetrics;
  onNameFocused: (() => void) | undefined;
}) {
  const workspaceContext = useWorkspaceTasksSession();
  const update = useUpdateProject();
  const props: ProjectDetailSlotProps = {
    project,
    workspaceContext,
    metrics,
    updateProject: (patch) => update(project.id, patch),
  };
  if (project.deletedAt !== null) return <ProjectDeletedSlot {...props} />;
  return <ProjectPage {...props} projects={projects} onNameFocused={onNameFocused} />;
}

function ProjectPage(
  props: ProjectDetailSlotProps & {
    projects: readonly WorkspaceProject[];
    onNameFocused: (() => void) | undefined;
  },
) {
  const { project, metrics, workspaceContext, updateProject } = props;
  const { workspace, canMutate, session, newTaskOpen } = workspaceContext;
  const navigate = useNavigate();
  const page = useRef<HTMLDivElement>(null);
  const actions = useProjectOutcomes(metrics.outcomes, (id) => {
    page.current
      ?.querySelector<HTMLButtonElement>(`[data-project-row="${outcomeRow(id)}"]`)
      ?.focus();
  });
  const { items } = useWorkspaceTasks(session);
  const [panel, setPanel] = useState<Panel | null | undefined>();
  const [taskKey, setTaskKey] = useState<string>();
  const [width, setWidth] = useState(0);
  const wide = width >= 720 + 8 + 376;
  const trigger = useRef<HTMLElement | null>(null);
  const returnFocus = useRef(false);
  const about = useRef<HTMLButtonElement>(null);
  const actionsMenu = useRef<HTMLButtonElement>(null);
  const nameButton = useRef<HTMLButtonElement>(null);
  const side = useRef<HTMLElement>(null);
  const shown = panel === undefined ? (wide ? "About" : null) : panel;
  const task =
    shown === "Task"
      ? items.find(
          (row) => row.deletedAt === null && (row.id === taskKey || row.identifier === taskKey),
        )
      : undefined;
  const active = shown === "Task" && !task ? null : shown;
  const overlay = active && width < 720 + 8 + (active === "Task" ? 560 : 376);
  const { items: documents, documents: projectDocuments } = useProjectDocuments(props);

  useLayoutEffect(() => {
    const node = page.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (returnFocus.current) {
      returnFocus.current = false;
      const source = trigger.current;
      (source?.isConnected ? source : about.current)?.focus();
    } else if (panel && active) side.current?.focus();
  }, [panel, active, taskKey]);

  function openPanel(next: Panel, source: HTMLElement | null) {
    trigger.current = source;
    returnFocus.current = false;
    setPanel(next);
  }

  const close = useCallback(() => {
    returnFocus.current = true;
    setPanel(active === "Activity" ? "About" : active === "Task" && wide ? "About" : null);
  }, [active, wide]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      newTaskOpen ||
      isTaskComposingKey(event) ||
      isEditableShortcutTarget(event.target)
    )
      return;
    if (event.target instanceof Element && !event.currentTarget.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    if (active) close();
    else void navigate(projectsLink(workspace.id));
  }

  return (
    <div
      ref={page}
      data-slot="project-detail"
      className="@container relative flex min-h-0 min-w-0 flex-1 gap-2 text-fg"
      onKeyDown={onKeyDown}
    >
      <article className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-11 shrink-0 items-center gap-1.5 px-3">
          <Link
            {...projectsLink(workspace.id)}
            className="flex h-7 items-center gap-1 rounded-inner text-body text-fg-muted no-underline hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <ChevronLeft aria-hidden="true" className="size-3.5" /> All Projects
          </Link>
          <span className="flex-1" />
          <Link
            {...workspacesLink(workspace.id)}
            className="flex h-7 items-center rounded-inner text-body text-fg-muted no-underline hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            All Tasks
          </Link>
          <Button
            ref={about}
            size="small"
            variant={active === "About" ? "secondary" : "ghost"}
            aria-expanded={active === "About"}
            onClick={(event) => {
              if (active === "About") close();
              else openPanel("About", event.currentTarget);
            }}
          >
            About
          </Button>
          <ProjectDetailActions
            project={project}
            updateProject={updateProject}
            editName={() => nameButton.current?.click()}
            triggerRef={actionsMenu}
            openActivity={() => openPanel("Activity", actionsMenu.current)}
          />
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-185 min-w-0 flex-col gap-5 px-5 pt-3.5 pb-6">
            <div>
              <div className="flex min-w-0 items-start gap-3">
                {canMutate ? (
                  <ProjectAppearancePicker
                    icon={project.icon}
                    color={project.color}
                    onIconChange={(icon) => updateProject({ icon })}
                    onColorChange={(color) => updateProject({ color })}
                  />
                ) : (
                  <ProjectIcon icon={project.icon} color={project.color} className="size-7" />
                )}
                <h1
                  aria-label={project.name}
                  className="m-0 min-w-0 flex-1 text-headline font-semibold wrap-anywhere"
                >
                  <ProjectTextField
                    key={String(canMutate)}
                    label="Project name"
                    editButton={(button) => {
                      nameButton.current = button;
                    }}
                    onInitialFocus={props.onNameFocused}
                    value={project.name}
                    canMutate={canMutate}
                    onCommit={(name) => updateProject({ name })}
                  />
                </h1>
              </div>
              {(project.summary || canMutate) && (
                <div className="mt-1.5 text-body-xl wrap-anywhere">
                  <ProjectTextField
                    key={String(canMutate)}
                    label="Goal"
                    value={project.summary}
                    canMutate={canMutate}
                    onCommit={(summary) => updateProject({ summary })}
                  />
                </div>
              )}
            </div>
            <ProjectOutcomes
              projectId={project.id}
              metrics={metrics}
              actions={actions}
              quiet={active === "Task"}
              openTask={(target, source) => {
                setTaskKey(target.id);
                openPanel("Task", source);
              }}
            />
          </div>
        </div>
        {workspaceContext.toastNotice && (
          <TaskUndoToast
            inFlow
            notice={workspaceContext.toastNotice}
            onUndo={workspaceContext.undoLast}
            onDismiss={workspaceContext.dismissToast}
          />
        )}
        <ProjectBottom {...props} actions={actions} />
      </article>
      {active && (
        <aside
          ref={side}
          tabIndex={-1}
          aria-label={
            active === "About" ? "About this Project" : active === "Task" ? "Task" : "Activity"
          }
          className={cn(
            "ring-hairline flex min-h-0 max-w-full flex-none flex-col overflow-hidden rounded-panel bg-surface-pane ring-line-hair outline-none",
            active === "Task" ? "w-140" : "w-94",
            overlay && "absolute inset-y-0 top-11 right-0 z-(--z-overlay) shadow-overlay",
          )}
        >
          <header className="flex h-11 shrink-0 items-center justify-between pr-2 pl-4">
            <h2 className="m-0 text-body font-semibold">{active}</h2>
            <Button
              iconOnly
              size="small"
              variant="ghost"
              onClick={close}
              aria-label={`Close ${active}`}
            >
              <X aria-hidden="true" />
            </Button>
          </header>
          {task ? (
            <TaskDetailCollabShell
              embedded
              task={task}
              onOpenTask={setTaskKey}
              onCloseTask={close}
              onOpenProject={(other) => {
                if (other.id === project.id) close();
                else void navigate(projectLink(workspace.id, other));
              }}
            />
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-4">
              {active === "Activity" ? (
                <ProjectActivity projectId={project.id} workspaceContext={workspaceContext} />
              ) : (
                <>
                  <ProjectProperties {...props} />
                  <ProjectDecisions key={project.id} {...props} />
                  <ProjectDocumentsSlot {...props} items={documents} documents={projectDocuments} />
                </>
              )}
            </div>
          )}
        </aside>
      )}
      <WorkspaceTaskCapture />
    </div>
  );
}

function ProjectBottom({
  project,
  metrics,
  workspaceContext,
  updateProject,
  actions,
}: ProjectDetailSlotProps & {
  actions: ReturnType<typeof useProjectOutcomes>;
}) {
  const newBot = use(NewBotContext);
  const { completed, total } = metrics.progress;
  const canManage = mayManageProject(project, workspaceContext);
  const { status } = project;
  const stopped = status === "paused" || status === "completed" || status === "canceled";
  const complete = total > 0 && completed === total;
  const note = actions.note;
  if (!workspaceContext.canMutate && !stopped) return null;
  return (
    <Card className="mx-auto mb-4 w-[calc(100%-3rem)] max-w-180 gap-1 rounded-card px-4 py-4 shadow-rest">
      {stopped ? (
        <>
          <h2 className="m-0 text-title font-semibold">
            {status === "completed"
              ? "Project finished"
              : status === "paused"
                ? "Project paused"
                : "Project canceled"}
          </h2>
          <p className="m-0 text-body-lg text-fg-muted">
            {status === "completed"
              ? "The page, its decisions and its Tasks stay."
              : "The outcomes, evidence and Tasks stay here."}
          </p>
          {canManage && (
            <Button
              className="mt-2 self-end px-3"
              onClick={() => updateProject({ status: "in_progress" })}
            >
              {status === "paused" ? "Continue" : "Reopen"}
            </Button>
          )}
        </>
      ) : note ? (
        <>
          <h2 className="m-0 text-title font-semibold">What is missing?</h2>
          <p className="m-0 text-body-lg text-fg-muted">Add a note to this outcome.</p>
          <ProjectDraft
            key={note.id}
            label="What is missing?"
            noteDraft={actions.noteDraft}
            onCancel={actions.dismissNote}
            onSave={(value, onQueued) => {
              const input = { projectId: project.id, id: note.id, note: value };
              if (!updateOutcomeInputSchema.safeParse(input).success) {
                workspaceContext.showInfoToast("Keep the note to 300 characters.");
                return;
              }
              return actions.send({ type: UPDATE_OUTCOME_MUTATION, input }, () => {
                onQueued();
                actions.dismissNote();
              })?.confirmed;
            }}
          />
        </>
      ) : complete ? (
        <>
          <h2 className="m-0 text-title font-semibold">
            {canManage ? "Is this what you wanted?" : "Everything is met"}
          </h2>
          <p className="m-0 text-body-lg text-fg-muted">
            {canManage
              ? "Everything you asked for is met. Finishing keeps the page and the decisions."
              : "The Project lead or a Workspace Owner can finish it."}
          </p>
          {canManage && (
            <Button
              variant="primary"
              className="mt-2 self-end px-3"
              onClick={() => updateProject({ status: "completed" })}
            >
              Finish Project
            </Button>
          )}
        </>
      ) : (
        <>
          <h2 className="m-0 text-title font-semibold">A Bot can plan the rest</h2>
          <p className="m-0 text-body-lg text-fg-muted">
            It reads your code, suggests what has to be true and makes the Tasks. You can also write
            all of it here by hand.
          </p>
          <Button
            className="mt-2 self-end px-3"
            onClick={() => {
              if (newBot) newBot();
              else workspaceContext.showInfoToast("Link a computer first to create a Bot.");
            }}
          >
            New Bot...
          </Button>
        </>
      )}
    </Card>
  );
}
