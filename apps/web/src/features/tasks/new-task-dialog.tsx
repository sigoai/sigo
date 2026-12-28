import { assigneeAccountId, memberAssignee, type TaskAssignee } from "@sigo/tasks/contract";
import {
  findTaskStatusByRole,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { Workspace, WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { ChevronRight, X } from "lucide-react";
import { useRef, useState } from "react";

import { cn, Dialog, DialogContent, DialogDescription, DialogTitle } from "../../ui/index.ts";
import { NewTaskDialogFooter } from "./new-task-dialog-footer.tsx";
import { NewTaskLabelRow, useNewTaskLabels } from "./new-task-label-row.tsx";
import {
  clearNewTaskDraft,
  createBlankNewTaskDraft,
  hasNewTaskDraftContent,
  readNewTaskDraft,
  writeNewTaskDraft,
  type NewTaskDraft,
} from "./task-draft-storage.ts";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import {
  TaskDueDatePicker,
  TaskAssigneePicker,
  TaskPriorityPicker,
  TaskStatusPicker,
} from "./task-pickers.tsx";
import { TaskProjectLabel, TaskProjectPicker } from "./task-project-picker.tsx";
import { TaskRichDescriptionInput } from "./task-rich-description-input.tsx";
import { isEditableShortcutTarget, isTaskComposingKey } from "./task-undo-stack.ts";

// New Task capture dialog matching DeskNewTask (`blank`, `filled`, `create-more`, `draft-restored`;
// Decision 0065, 0075, 0124, SIGO-653). Reused by the Workspace bar (`+ New Task`), `C` shortcut,
// empty state CTA, and `Cmd+K` Task search fallback (SIGO-655).

const TILE_DOT_CLASS: Readonly<Record<string, string>> = {
  "tile-1": "bg-fg-on-tile-1",
  "tile-2": "bg-fg-on-tile-2",
  "tile-3": "bg-fg-on-tile-3",
  "tile-4": "bg-fg-on-tile-4",
};

export interface NewTaskSubmitPayload {
  readonly title: string;
  readonly description: string;
  readonly statusId: string;
  readonly priority: TaskPriority;
  readonly assignee: TaskAssignee;
  readonly dueDate: string | null;
  readonly projectId?: string | null | undefined;
  readonly parentTaskId?: string | undefined;
  readonly labelIds?: readonly string[] | undefined;
  readonly restoreLabelIds?: readonly string[] | undefined;
}

export interface NewTaskDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspace: Workspace;
  readonly serviceOrigin: string;
  readonly statuses: readonly TaskStatusRow[];
  readonly members: readonly WorkspaceMember[];
  readonly projects?: readonly WorkspaceProject[] | undefined;
  readonly initialProjectId?: string | undefined;
  readonly initialParent?: TaskRow | undefined;
  readonly labels?: WorkspaceTaskLabels | undefined;
  readonly onCreate: (payload: NewTaskSubmitPayload) => void;
  /** Optional auth token provider enabling image paste/upload inside the New Task description editor. */
  readonly getToken?: (() => Promise<string>) | undefined;
  /** Optional initial title (e.g. from `Cmd+K` `New Task "<query>"` fallback). */
  readonly initialTitle?: string | undefined;
  /** Optional fixture overrides for Gallery / design-review rendering. */
  readonly initialCreateMore?: boolean | undefined;
  readonly initialJustCreatedTitle?: string | undefined;
  readonly initialDraftRestored?: boolean | undefined;
  readonly initialDraftOverride?: NewTaskDraft | undefined;
}

function resolveInitialDraft(options: {
  readonly serviceOrigin: string;
  readonly workspaceId: string;
  readonly defaultStatusId: string;
  readonly initialProjectId: string | undefined;
  readonly initialTitle: string | undefined;
  readonly initialDraftOverride: NewTaskDraft | undefined;
  readonly initialDraftRestored: boolean | undefined;
  readonly parentId: string | undefined;
}): { readonly draft: NewTaskDraft; readonly restored: boolean } {
  const project = options.initialProjectId ? { projectId: options.initialProjectId } : {};
  if (options.initialDraftOverride) {
    return {
      draft: { ...options.initialDraftOverride, ...project },
      restored: Boolean(options.initialDraftRestored),
    };
  }
  if (options.initialTitle && options.initialTitle.trim().length > 0) {
    return {
      draft: {
        ...createBlankNewTaskDraft(options.defaultStatusId),
        ...project,
        title: options.initialTitle.trim(),
      },
      restored: false,
    };
  }
  const saved = readNewTaskDraft(options.serviceOrigin, options.workspaceId, options.parentId);
  if (saved && hasNewTaskDraftContent(saved, options.defaultStatusId)) {
    return { draft: { ...saved, ...project }, restored: true };
  }
  return {
    draft: { ...createBlankNewTaskDraft(options.defaultStatusId), ...project },
    restored: false,
  };
}

export function NewTaskDialog(props: NewTaskDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open && <NewTaskDialogBody {...props} />}
    </Dialog>
  );
}

function NewTaskDialogBody({
  onOpenChange,
  workspace,
  serviceOrigin,
  statuses,
  members,
  projects,
  initialProjectId,
  initialParent,
  labels,
  onCreate,
  getToken,
  initialTitle,
  initialCreateMore = false,
  initialJustCreatedTitle,
  initialDraftRestored,
  initialDraftOverride,
}: NewTaskDialogProps) {
  const defaultStatusId = findTaskStatusByRole(statuses, "new_task")?.id ?? statuses[0]?.id ?? "";
  const titleRef = useRef<HTMLInputElement>(null);

  const [initial] = useState(() =>
    resolveInitialDraft({
      serviceOrigin,
      workspaceId: workspace.id,
      defaultStatusId,
      initialProjectId,
      initialTitle,
      initialDraftOverride,
      initialDraftRestored,
      parentId: initialParent?.id,
    }),
  );
  const [parent, setParent] = useState(initialParent);
  const parentProject = projects?.find(({ id }) => id === parent?.projectId);
  const dialogTitle = parent ? "New sub-task" : "New Task";
  const [draft, setDraft] = useState<NewTaskDraft>(initial.draft);
  const [draftRestored, setDraftRestored] = useState(initial.restored);
  const [createMore, setCreateMore] = useState(initialCreateMore);
  const [justCreatedTitle, setJustCreatedTitle] = useState<string | null>(
    initialJustCreatedTitle ?? null,
  );
  const [duePickerOpen, setDuePickerOpen] = useState(false);
  const [editorResetCounter, setEditorResetCounter] = useState(0);
  const [labelPickerOpen, setLabelPickerOpen] = useState(false);
  const [composingTitle, setComposingTitle] = useState(false);
  const { assigned, suggestions, toggleLabel, restoreLabel, recordRecent, clearSuggestions } =
    useNewTaskLabels({
      labels,
      draft,
      parent,
      composingTitle,
      updateDraft,
    });

  function updateDraft(patch: Partial<NewTaskDraft>) {
    setDraft((previous) => {
      const next: NewTaskDraft = { ...previous, ...patch };
      if (hasNewTaskDraftContent(next, defaultStatusId, initialProjectId ?? null)) {
        writeNewTaskDraft(serviceOrigin, workspace.id, next, initialParent?.id);
      } else {
        clearNewTaskDraft(serviceOrigin, workspace.id, initialParent?.id);
      }
      return next;
    });
  }

  function blankDraft(): NewTaskDraft {
    return {
      ...createBlankNewTaskDraft(defaultStatusId),
      ...(initialProjectId && { projectId: initialProjectId }),
      ...(parent && { priority: initial.draft.priority, assignee: initial.draft.assignee }),
    };
  }

  function handleDiscard() {
    clearNewTaskDraft(serviceOrigin, workspace.id, initialParent?.id);
    setDraft(blankDraft());
    clearSuggestions();
    setEditorResetCounter((n) => n + 1);
    setDraftRestored(false);
    setJustCreatedTitle(null);
    titleRef.current?.focus();
  }

  const trimmedTitle = draft.title.trim();
  const canSubmit = trimmedTitle.length > 0;

  function handleSubmit() {
    if (!canSubmit) return;
    onCreate({
      title: trimmedTitle,
      description: draft.description,
      statusId: draft.statusId,
      priority: draft.priority,
      assignee: draft.assignee,
      dueDate: draft.dueDate,
      ...(assigned.length > 0 && { labelIds: assigned.map(({ id }) => id) }),
      ...(draft.restoreLabelIds?.length && { restoreLabelIds: draft.restoreLabelIds }),
      ...(parent && { parentTaskId: parent.id }),
      ...(!parent &&
        draft.projectId !== undefined && {
          projectId: projects?.some(({ id }) => id === draft.projectId) ? draft.projectId : null,
        }),
    });
    recordRecent();
    clearNewTaskDraft(serviceOrigin, workspace.id, initialParent?.id);
    setLabelPickerOpen(false);
    clearSuggestions();
    setDraftRestored(false);
    setEditorResetCounter((n) => n + 1);
    if (createMore) {
      setJustCreatedTitle(trimmedTitle);
      setDraft(blankDraft());
      requestAnimationFrame(() => {
        titleRef.current?.focus();
      });
    } else {
      setJustCreatedTitle(null);
      setDraft(blankDraft());
      onOpenChange(false);
    }
  }

  const visibilityHint =
    workspace.memberCount === 1
      ? "Only you can see this Workspace"
      : `Visible to ${String(workspace.memberCount)} Workspace members`;
  const tileDotClass = TILE_DOT_CLASS[workspace.color] ?? "bg-fg-on-tile-1";

  return (
    <DialogContent
      aria-label={dialogTitle}
      showCloseButton={false}
      anchor="top"
      size="wide"
      className="gap-0 overflow-hidden p-0 sm:max-w-150"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        titleRef.current?.focus();
      }}
      onKeyDown={(event) => {
        if (isTaskComposingKey(event) || composingTitle || event.defaultPrevented) return;
        if (
          labels &&
          !labelPickerOpen &&
          event.key.toLowerCase() === "l" &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.repeat &&
          !isEditableShortcutTarget(event.target)
        ) {
          event.preventDefault();
          event.stopPropagation();
          setLabelPickerOpen(true);
        }
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
          event.preventDefault();
          handleSubmit();
        }
      }}
    >
      <DialogTitle className="sr-only">{dialogTitle}</DialogTitle>
      <DialogDescription className="sr-only">Create a Task in {workspace.name}.</DialogDescription>

      {/* Top breadcrumb row */}
      <div className="flex items-center gap-2 px-4 pt-3.5 pr-3.5">
        <span
          title={visibilityHint}
          aria-label={`Workspace: ${workspace.name}`}
          className="inline-flex h-6.5 items-center gap-1.5 rounded-capsule bg-fill-regular px-2 text-label"
        >
          <span
            aria-hidden="true"
            className={cn("size-2.5 flex-none rounded-tile", tileDotClass)}
          />
          <span className="font-medium text-fg">{workspace.name}</span>
        </span>
        <ChevronRight aria-hidden="true" className="size-3 text-fg-subtle" />
        {parent && (
          <>
            <span
              className="min-w-0 truncate rounded-capsule bg-fill-regular px-2 py-1 text-label text-fg-muted"
              title={`Parent: ${parent.title}`}
            >
              {parent.identifier && `${parent.identifier} `}
              {parent.title}
            </span>
            <button
              type="button"
              aria-label="Remove parent"
              onClick={() => {
                setParent(undefined);
                updateDraft({ projectId: parent.projectId });
              }}
              className="grid size-6 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              <X aria-hidden="true" className="size-3" />
            </button>
            <ChevronRight aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
          </>
        )}
        <span className="flex-none text-body text-fg-muted">{dialogTitle}</span>
        <span className="flex-1" />
        <button
          type="button"
          aria-label="Close"
          onClick={() => onOpenChange(false)}
          className="grid size-7 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      </div>

      {/* Title, description, and property chips */}
      <div className="flex flex-col gap-2.5 px-5 py-3.5">
        <input
          ref={titleRef}
          type="text"
          aria-label="Title"
          placeholder="Task title"
          value={draft.title}
          maxLength={500}
          onChange={(event) => updateDraft({ title: event.target.value })}
          onCompositionStart={() => setComposingTitle(true)}
          onCompositionEnd={() => setComposingTitle(false)}
          className="h-7 w-full border-0 bg-transparent p-0 text-title-lg font-medium text-fg outline-none placeholder:text-fg-subtle"
        />
        <TaskRichDescriptionInput
          value={draft.description}
          onChange={(description) => updateDraft({ description })}
          workspaceId={workspace.id}
          serviceOrigin={serviceOrigin}
          getToken={getToken}
          resetCounter={editorResetCounter}
        />
        <div role="group" aria-label="Properties" className="flex flex-wrap items-center gap-1.5">
          <TaskStatusPicker
            value={draft.statusId}
            statuses={statuses}
            onChange={(statusId) => updateDraft({ statusId })}
          />
          {parent && (
            <span
              title={`Follows ${parent.identifier ?? parent.title}`}
              className="inline-flex h-6.5 min-w-0 items-center gap-1.5 rounded-capsule border border-line-control px-2 text-label text-fg-muted"
            >
              <TaskProjectLabel project={parentProject} />
            </span>
          )}
          {!parent && projects && (
            <TaskProjectPicker
              projects={projects}
              projectId={draft.projectId ?? null}
              onChange={(projectId) => updateDraft({ projectId })}
            />
          )}
          <TaskPriorityPicker
            value={draft.priority}
            onChange={(priority) => updateDraft({ priority })}
          />
          <TaskAssigneePicker
            value={assigneeAccountId(draft.assignee)}
            members={members}
            onChange={(accountId) => updateDraft({ assignee: memberAssignee(accountId) })}
          />
          <TaskDueDatePicker
            value={draft.dueDate}
            open={duePickerOpen}
            onOpenChange={setDuePickerOpen}
            onChange={(dueDate) => updateDraft({ dueDate })}
          />
        </div>
        {labels && (
          <NewTaskLabelRow
            labels={labels}
            assigned={assigned}
            suggestions={suggestions}
            open={labelPickerOpen}
            onOpenChange={setLabelPickerOpen}
            onToggle={toggleLabel}
            onRestore={restoreLabel}
          />
        )}
      </div>

      <NewTaskDialogFooter
        justCreatedTitle={justCreatedTitle}
        draftRestored={draftRestored}
        createMore={createMore}
        canSubmit={canSubmit}
        isSubTask={Boolean(parent)}
        onDiscard={handleDiscard}
        onSubmit={handleSubmit}
        onCreateMoreChange={setCreateMore}
      />
    </DialogContent>
  );
}
