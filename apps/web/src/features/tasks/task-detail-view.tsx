import {
  TASK_PRIORITY_LABELS,
  type TaskEvent,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { useWorkspaceTaskStatuses, useWorkspaceTasks } from "@sigo/tasks/headless";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { MoreHorizontal } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { pageHrefOr } from "../account/page-location.ts";
import {
  isActiveProject,
  useWorkspaceProjects,
} from "../workspaces/projects/workspace-projects.ts";
import { TaskActivityTimeline } from "./task-activity-timeline.tsx";
import { TaskDescriptionSection } from "./task-description-section.tsx";
import {
  buildTaskShareUrl,
  copyTextToClipboard,
  waitForConfirmedTaskNumber,
} from "./task-detail-helpers.ts";
import {
  TaskDetailPropertiesSidebar,
  TaskDetailPropertyChips,
  type DetailPickerKind,
} from "./task-detail-properties.tsx";
import { formatShortDueDate } from "./task-glyphs.tsx";
import { TaskProjectOptions } from "./task-project-picker.tsx";
import {
  isAppleTaskKeyboard,
  isEditableShortcutTarget,
  isTaskComposingKey,
} from "./task-undo-stack.ts";
import { TaskUndoToast } from "./task-undo-toast.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// Workspace Task detail view matching DeskTaskDetail (`planned`, `menu`, `owner-cleared`, `guest`,
// `width=narrow`; Decisions 0066, 0072, 0075, 0124; SIGO-654).
// Exposes `renderDescription` and `renderHistoryPanel` slots so SIGO-655 swaps in Tiptap 3 + Yjs
// collaborative editing and Description history with minimal diff.

const NARROW_CONTAINER_THRESHOLD = 860;

export interface TaskDetailDescriptionSlotProps {
  readonly task: TaskRow;
  readonly readOnly: boolean;
  readonly historyOpen: boolean;
  readonly onCloseHistory: () => void;
}

export interface TaskDetailViewProps {
  readonly task: TaskRow;
  readonly onCloseTask: () => void;
  readonly onOpenProject?: ((project: WorkspaceProject) => void) | undefined;
  /** Optional deterministic clock override for tests and Gallery fixtures. */
  readonly now?: number | undefined;
  /** Optional static Activity events override for tests and Gallery fixtures. */
  readonly eventsOverride?: readonly TaskEvent[] | undefined;
  /** Optional layout override for narrow-width tests and Gallery fixtures. */
  readonly forceNarrow?: boolean | undefined;
  /** Optional initial More actions menu open state for Gallery fixtures. */
  readonly initialMenuOpen?: boolean | undefined;
  /** SIGO-655 seam: swap in collaborative Tiptap 3 + Yjs description editor. */
  readonly renderDescription?: ((props: TaskDetailDescriptionSlotProps) => ReactNode) | undefined;
  /** SIGO-655 seam: Description history panel toggled from More actions (right column on wide, stacked on narrow). */
  readonly renderHistoryPanel?:
    | ((props: {
        readonly task: TaskRow;
        readonly isNarrow: boolean;
        readonly onClose: () => void;
      }) => ReactNode)
    | undefined;
  /** Optional callback fired when Description history opens or closes. */
  readonly onHistoryOpenChange?: ((open: boolean) => void) | undefined;
}

function formatTaskRef(task: TaskRow, workspaceKey: string): string {
  if (task.identifier) return task.identifier;
  if (task.number !== null) return `${workspaceKey}-${String(task.number)}`;
  return task.title;
}

function useIsNarrowDetail(
  containerRef: React.RefObject<HTMLDivElement | null>,
  forceNarrow: boolean | undefined,
): boolean {
  const [measuredNarrow, setMeasuredNarrow] = useState(false);

  useEffect(() => {
    if (forceNarrow !== undefined) return;
    const node = containerRef.current;
    if (!node) return;

    const update = () => {
      const width = node.clientWidth;
      if (width > 0) {
        setMeasuredNarrow(width < NARROW_CONTAINER_THRESHOLD);
      }
    };

    update();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(update);
      observer.observe(node);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [containerRef, forceNarrow]);

  return forceNarrow ?? measuredNarrow;
}

export function TaskDetailView({
  task,
  onCloseTask,
  onOpenProject,
  now: fixedNow,
  eventsOverride,
  forceNarrow,
  initialMenuOpen = false,
  renderDescription,
  renderHistoryPanel,
  onHistoryOpenChange,
}: TaskDetailViewProps) {
  const {
    workspace,
    serviceOrigin,
    session,
    sessionSeq,
    members,
    canMutate,
    workspaceKey,
    isOffline,
    toastNotice,
    newTaskOpen,
    openNewTask,
    updateTask,
    deleteTask,
    undoLast,
    showInfoToast,
    dismissToast,
  } = useWorkspaceTasksSession();

  const statusesQuery = useWorkspaceTaskStatuses(session);
  const { items: projectRows } = useWorkspaceProjects(session);
  const { items: taskRows } = useWorkspaceTasks(session);
  const projects = projectRows.filter(isActiveProject);
  const project = projects.find(({ id }) => id === task.projectId);
  const parent = taskRows.find(({ id }) => id === task.parentTaskId);
  const statuses = statusesQuery.items;
  const containerRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const copyAbortRef = useRef<AbortController | null>(null);

  const isNarrow = useIsNarrowDetail(containerRef, forceNarrow);
  const [activePicker, setActivePicker] = useState<DetailPickerKind | null>(null);
  const [menuOpen, setMenuOpen] = useState(initialMenuOpen);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(task.title);
  const [trackedTaskId, setTrackedTaskId] = useState(task.id);
  const [clockNow, setClockNow] = useState(() => Date.now());

  if (task.id !== trackedTaskId) {
    setTrackedTaskId(task.id);
    setEditingTitle(false);
    setTitleDraft(task.title);
    setActivePicker(null);
    setHistoryOpen(false);
  }

  useEffect(() => {
    if (fixedNow !== undefined) return;
    const timer = setInterval(() => setClockNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [fixedNow]);

  useEffect(() => {
    return () => {
      copyAbortRef.current?.abort();
      copyAbortRef.current = null;
    };
  }, [task.id]);

  function updateHistoryOpen(nextOpen: boolean) {
    setHistoryOpen(nextOpen);
    onHistoryOpenChange?.(nextOpen);
  }

  const now = fixedNow ?? clockNow;
  const statusById = new Map<string, TaskStatusRow>();
  for (const status of statuses) {
    statusById.set(status.id, status);
  }
  const memberNameById = new Map<string, string>();
  for (const member of members) {
    memberNameById.set(member.accountId, member.name);
  }

  const refLabel = formatTaskRef(task, workspaceKey);
  const pendingNumber = task.number === null;
  const displayIdentifier = pendingNumber
    ? `${workspaceKey}-\u2026`
    : workspaceKey
      ? `${workspaceKey}-${String(task.number)}`
      : (task.identifier ?? `${workspaceKey}-${String(task.number)}`);

  const currentStatus = statusById.get(task.statusId);
  const canceledStatus = statuses.find((status) => status.anchor === "canceled");
  const canCancelTask =
    canMutate && canceledStatus !== undefined && currentStatus?.category !== "canceled";

  function startEditingTitle() {
    if (!canMutate) return;
    setTitleDraft(task.title);
    setEditingTitle(true);
    requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
  }

  function commitTitle() {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === task.title) {
      setTitleDraft(task.title);
      return;
    }
    updateTask(task, { title: trimmed }, `${refLabel} renamed`);
  }

  function handleTitleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (isTaskComposingKey(event)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      commitTitle();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setTitleDraft(task.title);
      setEditingTitle(false);
    }
  }

  function handleChangeStatus(statusId: string) {
    setActivePicker(null);
    if (!canMutate || statusId === task.statusId) return;
    const statusName = statusById.get(statusId)?.name ?? statusId;
    updateTask(task, { statusId }, `${refLabel} moved to ${statusName}`);
  }

  function handleChangePriority(priority: TaskPriority) {
    setActivePicker(null);
    if (!canMutate || priority === task.priority) return;
    updateTask(task, { priority }, `${refLabel} priority set to ${TASK_PRIORITY_LABELS[priority]}`);
  }

  function handleChangeOwner(ownerId: string | null) {
    setActivePicker(null);
    if (!canMutate || ownerId === task.ownerId) return;
    const message =
      ownerId === null
        ? `${refLabel} unassigned`
        : `${refLabel} assigned to ${memberNameById.get(ownerId) ?? "member"}`;
    updateTask(task, { ownerId }, message);
  }

  function handleChangeDueDate(dueDate: string | null) {
    setActivePicker(null);
    if (!canMutate || dueDate === task.dueDate) return;
    const message =
      dueDate === null
        ? `${refLabel} due date cleared`
        : `${refLabel} due ${formatShortDueDate(dueDate)}`;
    updateTask(task, { dueDate }, message);
  }

  function handleChangeProject(projectId: string | null) {
    if (!canMutate || task.parentTaskId !== null || task.projectId === projectId) return;
    const name = projects.find(({ id }) => id === projectId)?.name;
    updateTask(
      task,
      { projectId },
      name ? `Moved ${displayIdentifier} to ${name}` : `Removed Project from ${displayIdentifier}`,
    );
  }

  function handleDeleteTask() {
    if (!canMutate) return;
    deleteTask(task);
    onCloseTask();
  }

  function handleCancelTask() {
    if (!canCancelTask || !canceledStatus) return;
    handleChangeStatus(canceledStatus.id);
  }

  function copyWithConfirmedNumber(kind: "link" | "id") {
    copyAbortRef.current?.abort();
    const controller = new AbortController();
    copyAbortRef.current = controller;

    void waitForConfirmedTaskNumber(session, task.id, controller.signal)
      .then(async (confirmed) => {
        if (controller.signal.aborted) return;
        let text: string;
        let toastText: string;
        if (kind === "id") {
          text = confirmed.identifier;
          toastText = `Copied ${confirmed.identifier}`;
        } else {
          const href = pageHrefOr("https://sigo.sh/");
          text = buildTaskShareUrl(href, workspace.id, confirmed.identifier, { serviceOrigin });
          toastText = `Copied link to ${confirmed.identifier}`;
        }
        await copyTextToClipboard(text);
        if (!controller.signal.aborted) {
          showInfoToast(toastText);
        }
      })
      .catch(() => {
        // Ignore aborted waits when the user navigates away or starts a new copy request.
      });
  }

  const handleWindowKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (isTaskComposingKey(event) || event.defaultPrevented) return;
    if (newTaskOpen || menuOpen || activePicker !== null) return;
    if (isEditableShortcutTarget(event.target)) return;
    if (event.target instanceof Element && event.target.closest('[role="dialog"]')) {
      return;
    }

    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.shiftKey && !event.altKey && (event.key === "," || event.key === "<")) {
      event.preventDefault();
      copyWithConfirmedNumber("link");
      return;
    }
    if (mod && !event.shiftKey && !event.altKey && event.key === ".") {
      event.preventDefault();
      copyWithConfirmedNumber("id");
      return;
    }

    if (!canMutate) return;

    if (mod && !event.shiftKey && !event.altKey && event.key === "Backspace") {
      event.preventDefault();
      handleDeleteTask();
      return;
    }
    if (mod || event.altKey) return;

    const lower = event.key.toLowerCase();
    if (lower === "c" && !event.shiftKey) {
      event.preventDefault();
      openNewTask();
      return;
    }
    if (lower === "s" && !event.shiftKey) {
      event.preventDefault();
      setActivePicker("status");
      return;
    }
    if (lower === "p" && !event.shiftKey) {
      event.preventDefault();
      setActivePicker("priority");
      return;
    }
    if (lower === "a" && !event.shiftKey) {
      event.preventDefault();
      setActivePicker("owner");
      return;
    }
    if (lower === "d" && event.shiftKey) {
      event.preventDefault();
      setActivePicker("dueDate");
    }
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const listener = (event: globalThis.KeyboardEvent) => handleWindowKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const copyLinkHint = isAppleTaskKeyboard ? "\u2318\u21E7," : "Ctrl+Shift+,";
  const copyIdHint = isAppleTaskKeyboard ? "\u2318." : "Ctrl+.";
  const deleteHint = isAppleTaskKeyboard ? "\u2318\u232B" : "Ctrl+Bksp";

  const createdEventActorName = eventsOverride?.find((ev) => ev.kind === "created")?.actorName;

  const propertiesProps = {
    task,
    statuses,
    members,
    canMutate,
    now,
    activePicker,
    onActivePickerChange: setActivePicker,
    onChangeStatus: handleChangeStatus,
    onChangePriority: handleChangePriority,
    onChangeOwner: handleChangeOwner,
    onChangeDueDate: handleChangeDueDate,
    projects,
    project,
    parentIdentifier: parent?.identifier ?? null,
    onChangeProject: handleChangeProject,
    ...(createdEventActorName ? { creatorFallbackName: createdEventActorName } : {}),
  };

  return (
    <div
      ref={containerRef}
      data-slot="task-detail-view"
      aria-label={`Task ${displayIdentifier} ${task.title}`}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-card text-body text-fg"
    >
      {/* Header: breadcrumb + More actions menu */}
      <header className="flex h-11 flex-none items-center gap-2 pr-3 pl-4">
        <nav
          aria-label="Breadcrumb"
          className="flex min-w-0 items-center gap-1.5 text-body text-fg-subtle"
        >
          <button
            type="button"
            onClick={project && onOpenProject ? () => onOpenProject(project) : onCloseTask}
            className="cursor-pointer truncate rounded-inner border-0 bg-transparent px-1 py-0.5 text-body text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            {project?.name ?? workspace.name}
          </button>
          <span aria-hidden="true">/</span>
          <span
            aria-current="page"
            {...(pendingNumber && { "aria-label": "Number pending" })}
            className={
              pendingNumber
                ? "flex-none text-fg-subtle tabular-nums"
                : "flex-none text-fg-muted tabular-nums"
            }
          >
            {displayIdentifier}
          </span>
        </nav>

        <span className="flex-1" />

        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="More actions"
              className="grid size-7.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected"
            >
              <MoreHorizontal aria-hidden="true" className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" aria-label="More actions" className="w-60">
            <DropdownMenuItem onSelect={() => copyWithConfirmedNumber("link")}>
              <span>Copy link</span>
              <DropdownMenuShortcut>{copyLinkHint}</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => copyWithConfirmedNumber("id")}>
              <span>Copy ID</span>
              <DropdownMenuShortcut>{copyIdHint}</DropdownMenuShortcut>
            </DropdownMenuItem>
            {(renderHistoryPanel !== undefined || canMutate) && <DropdownMenuSeparator />}
            {renderHistoryPanel !== undefined && (
              <DropdownMenuItem onSelect={() => updateHistoryOpen(!historyOpen)}>
                <span>{historyOpen ? "Hide description history" : "Show description history"}</span>
              </DropdownMenuItem>
            )}
            {canMutate && task.parentTaskId === null && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>Move to Project</DropdownMenuSubTrigger>
                <DropdownMenuSubContent aria-label="Move to Project">
                  <TaskProjectOptions
                    projects={projects}
                    projectId={project?.id ?? null}
                    onChange={handleChangeProject}
                  />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
            {canCancelTask && (
              <DropdownMenuItem onSelect={handleCancelTask}>
                <span>Cancel Task</span>
              </DropdownMenuItem>
            )}
            {canMutate && (
              <DropdownMenuItem variant="destructive" onSelect={handleDeleteTask}>
                <span>Delete Task</span>
                <DropdownMenuShortcut>{deleteHint}</DropdownMenuShortcut>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {/* Main split body: left column (Title + narrow chips + Description + Activity), right Properties/History column */}
      <div className={isNarrow ? "flex min-h-0 flex-1 flex-col" : "flex min-h-0 flex-1"}>
        {isNarrow &&
          historyOpen &&
          renderHistoryPanel?.({
            task,
            isNarrow: true,
            onClose: () => updateHistoryOpen(false),
          })}

        <section
          aria-label="Task"
          className="flex min-w-0 flex-1 justify-center overflow-y-auto px-10 pt-2 pb-16"
        >
          <div className="flex w-full max-w-170 flex-none flex-col gap-5">
            {/* Inline editable title (plain h1 for Guests) */}
            <div>
              {!canMutate ? (
                <h1 className="m-0 text-display-sm font-semibold tracking-tight text-fg">
                  {task.title}
                </h1>
              ) : editingTitle ? (
                <h1 className="m-0 text-display-sm font-semibold tracking-tight text-fg">
                  <input
                    ref={titleInputRef}
                    type="text"
                    aria-label="Task title"
                    value={titleDraft}
                    onChange={(event) => setTitleDraft(event.target.value)}
                    onBlur={commitTitle}
                    onKeyDown={handleTitleKeyDown}
                    className="font-inherit tracking-inherit m-0 -mx-1 block w-full rounded-inner border-0 bg-fill-faint px-1 py-0 text-fg text-inherit ring-2 ring-line-focus outline-none"
                  />
                </h1>
              ) : (
                <h1 className="m-0 text-display-sm font-semibold tracking-tight text-fg">
                  <button
                    type="button"
                    data-slot="task-title-button"
                    onClick={startEditingTitle}
                    className="font-inherit tracking-inherit m-0 -mx-1 block w-full cursor-text rounded-inner border-0 bg-transparent px-1 py-0 text-left text-fg text-inherit outline-none hover:bg-fill-faint focus-visible:ring-2 focus-visible:ring-line-focus"
                  >
                    {task.title}
                  </button>
                </h1>
              )}
            </div>

            {/* Folded property chips on narrow viewports */}
            {isNarrow && <TaskDetailPropertyChips {...propertiesProps} />}

            {/* Description section (clean seam for SIGO-655 Tiptap 3 + Yjs) */}
            {renderDescription ? (
              renderDescription({
                task,
                readOnly: !canMutate,
                historyOpen,
                onCloseHistory: () => updateHistoryOpen(false),
              })
            ) : (
              <TaskDescriptionSection task={task} readOnly={!canMutate} />
            )}

            {/* Activity system timeline */}
            <TaskActivityTimeline
              serviceOrigin={serviceOrigin}
              workspaceId={workspace.id}
              taskId={task.id}
              taskUpdatedAt={task.updatedAt}
              session={session}
              sessionSeq={sessionSeq}
              statuses={statuses}
              members={members}
              isOffline={isOffline}
              now={now}
              eventsOverride={eventsOverride}
            />
          </div>
        </section>

        {/* Right-hand Properties column or SIGO-655 Description history panel on wide viewports */}
        {!isNarrow &&
          (historyOpen && renderHistoryPanel ? (
            renderHistoryPanel({
              task,
              isNarrow: false,
              onClose: () => updateHistoryOpen(false),
            })
          ) : (
            <TaskDetailPropertiesSidebar {...propertiesProps} />
          ))}
      </div>

      {toastNotice && (
        <TaskUndoToast notice={toastNotice} onUndo={undoLast} onDismiss={dismissToast} />
      )}
    </div>
  );
}
