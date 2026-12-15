import {
  DEFAULT_NEW_TASK_STATUS_ID,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { Workspace, WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { Check, ChevronRight, X } from "lucide-react";
import { useRef, useState } from "react";

import {
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Switch,
} from "../../ui/index.ts";
import {
  clearNewTaskDraft,
  createBlankNewTaskDraft,
  hasNewTaskDraftContent,
  readNewTaskDraft,
  writeNewTaskDraft,
  type NewTaskDraft,
} from "./task-draft-storage.ts";
import {
  TaskDueDatePicker,
  TaskOwnerPicker,
  TaskPriorityPicker,
  TaskStatusPicker,
} from "./task-pickers.tsx";
import { TaskProjectLabel, TaskProjectPicker } from "./task-project-picker.tsx";
import { TaskRichDescriptionInput } from "./task-rich-description-input.tsx";
import { isAppleTaskKeyboard, isTaskComposingKey } from "./task-undo-stack.ts";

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
  readonly ownerId: string | null;
  readonly dueDate: string | null;
  readonly projectId?: string | null | undefined;
  readonly parentTaskId?: string | undefined;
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
  onCreate,
  getToken,
  initialTitle,
  initialCreateMore = false,
  initialJustCreatedTitle,
  initialDraftRestored,
  initialDraftOverride,
}: NewTaskDialogProps) {
  const defaultStatusId =
    statuses.find((status) => status.isDefault)?.id ?? DEFAULT_NEW_TASK_STATUS_ID;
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
      ...(parent && { priority: initial.draft.priority, ownerId: initial.draft.ownerId }),
    };
  }

  function handleDiscard() {
    clearNewTaskDraft(serviceOrigin, workspace.id, initialParent?.id);
    setDraft(blankDraft());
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
      ownerId: draft.ownerId,
      dueDate: draft.dueDate,
      ...(parent && { parentTaskId: parent.id }),
      ...(!parent &&
        draft.projectId !== undefined && {
          projectId: projects?.some(({ id }) => id === draft.projectId) ? draft.projectId : null,
        }),
    });
    clearNewTaskDraft(serviceOrigin, workspace.id, initialParent?.id);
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
  const submitKeyHint = isAppleTaskKeyboard ? "\u2318\u21B5" : "Ctrl\u21B5";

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
        if (isTaskComposingKey(event)) return;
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
          <TaskOwnerPicker
            value={draft.ownerId}
            members={members}
            onChange={(ownerId) => updateDraft({ ownerId })}
          />
          <TaskDueDatePicker
            value={draft.dueDate}
            open={duePickerOpen}
            onOpenChange={setDuePickerOpen}
            onChange={(dueDate) => updateDraft({ dueDate })}
          />
        </div>
      </div>

      {/* Footer row: status/draft controls, Create more toggle, Create Task CTA */}
      <div className="flex items-center gap-2 border-t border-line-hair px-4 py-2.5 pb-3.5">
        {justCreatedTitle !== null ? (
          <span
            role="status"
            className="inline-flex min-w-0 items-center gap-1.5 text-label text-fg-muted"
          >
            <Check aria-hidden="true" className="size-3 flex-none text-status-done" />
            <span className="truncate">Created {justCreatedTitle}</span>
          </span>
        ) : draftRestored ? (
          <div className="flex items-center gap-1.5">
            <span className="text-label text-fg-subtle">Draft restored</span>
            <button
              type="button"
              onClick={handleDiscard}
              className="h-6.5 cursor-pointer rounded-capsule border-0 bg-transparent px-2.5 text-label font-medium text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              Discard
            </button>
          </div>
        ) : null}

        <span className="flex-1" />

        <label className="mr-1.5 inline-flex cursor-pointer items-center gap-2 text-label text-fg-muted select-none">
          <Switch
            size="sm"
            aria-label="Create more"
            checked={createMore}
            onCheckedChange={setCreateMore}
          />
          <span>Create more</span>
        </label>

        <button
          type="button"
          disabled={!canSubmit}
          onClick={handleSubmit}
          className={cn(
            "inline-flex h-8.5 items-center gap-2 rounded-capsule border-0 px-4 text-body font-semibold outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
            canSubmit
              ? "cursor-pointer bg-accent text-fg-on-accent hover:opacity-90"
              : "cursor-default bg-fill-regular text-fg-disabled",
          )}
        >
          <span>{parent ? "Create sub-task" : "Create Task"}</span>
          <kbd className="font-sans text-caption opacity-70">{submitKeyHint}</kbd>
        </button>
      </div>
    </DialogContent>
  );
}
