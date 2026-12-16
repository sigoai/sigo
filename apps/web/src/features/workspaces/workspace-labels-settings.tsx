import {
  createTaskLabelOptimistically,
  taskLabelsCollectionDescriptor,
  tasksCollectionDescriptor,
  updateTaskLabelOptimistically,
} from "@sigo/tasks/client";
import {
  WORKSPACE_TASK_LABEL_LIMIT,
  WORKSPACE_TASK_LABEL_LIMIT_MESSAGE,
  compareTaskLabels,
  isCanonicalTaskLabel,
  leastUsedTaskLabelColor,
  resolveTaskLabels,
  taskLabelNameKey,
  type TaskLabelRow,
  type UpdateTaskLabelInput,
} from "@sigo/tasks/contract";
import {
  WorkspaceSyncMutationRejectedError,
  useWorkspaceSyncCollection,
} from "@sigo/workspaces/headless";
import { Link } from "@tanstack/react-router";
import { Plus, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { Button, cn, Input, Popover, PopoverContent, PopoverTrigger } from "../../ui/index.ts";
import {
  formatTaskDetailDate,
  isEditableShortcutTarget,
  isTaskComposingKey,
  TaskLabelDot,
  TaskUndoToast,
  useOptionalWorkspaceTasksSession,
  type WorkspaceTasksContextValue,
} from "../tasks/index.ts";
import {
  LabelColorPalette,
  labelColorName,
  WorkspaceLabelEditor,
  type LabelFields,
} from "./workspace-label-editor.tsx";
import { useWorkspaceLabelMerge, WorkspaceLabelActions } from "./workspace-label-merge.tsx";
import { workspaceLabelTasksLink } from "./workspaces-links.ts";

const CELL_BUTTON =
  "min-w-0 cursor-pointer truncate rounded-row px-1 text-left outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus";
const ROW_GRID =
  "grid grid-cols-[1.5rem_minmax(3.5rem,9.25rem)_minmax(0,1fr)_2.75rem_4.875rem_1.625rem] items-center gap-2 px-1 sm:gap-3 max-sm:grid-cols-[1.5rem_minmax(0,1fr)_2.75rem_4.875rem_1.625rem]";
const MEMBER_DATE = "truncate text-label text-fg-subtle";

type Editor = {
  readonly initial: LabelFields;
  readonly label?: TaskLabelRow;
  readonly focusDescription: boolean;
};

export function WorkspaceLabelsSettings() {
  const sync = useOptionalWorkspaceTasksSession();
  if (!sync)
    return (
      <p role="status" className="text-body text-fg-muted">
        Loading labels…
      </p>
    );
  if (!sync.canMutate) return null;
  return <ConnectedWorkspaceLabels sync={sync} />;
}

function ConnectedWorkspaceLabels({ sync }: { readonly sync: WorkspaceTasksContextValue }) {
  const { session, workspace, currentAccountId, members } = sync;
  const { items: labels, isReady } = useWorkspaceSyncCollection(
    session,
    taskLabelsCollectionDescriptor,
  );
  const { items: tasks } = useWorkspaceSyncCollection(session, tasksCollectionDescriptor);
  const [filter, setFilter] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [colorOpen, setColorOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const sectionRef = useRef<HTMLElement>(null);
  const canonical = labels.filter(isCanonicalTaskLabel);
  const active = canonical.filter((label) => label.archivedAt === null);
  const query = filter.trim();
  const queryKey = taskLabelNameKey(query);
  const matching = active
    .filter(
      (label) =>
        label.nameKey.includes(queryKey) || taskLabelNameKey(label.description).includes(queryKey),
    )
    .sort(compareTaskLabels);
  const counts = useMemo(() => {
    const byId = new Map(labels.map((label) => [label.id, label]));
    const next = new Map<string, number>();
    for (const task of tasks) {
      if (task.deletedAt !== null) continue;
      for (const { id } of resolveTaskLabels(task.labelIds, byId))
        next.set(id, (next.get(id) ?? 0) + 1);
    }
    return next;
  }, [labels, tasks]);
  const mergeAction = useWorkspaceLabelMerge(session, counts);
  const memberNames = new Map(members.map(({ accountId, name }) => [accountId, name]));
  const atCapacity = canonical.length >= WORKSPACE_TASK_LABEL_LIMIT;

  function reportFailure(error: unknown) {
    setNotice(
      error instanceof WorkspaceSyncMutationRejectedError
        ? error.rejection.reason
        : "Could not save the label.",
    );
  }

  function update(input: UpdateTaskLabelInput) {
    setNotice("");
    void updateTaskLabelOptimistically(session, input, currentAccountId).catch(reportFailure);
  }

  function startCreate(name = "") {
    setEditor({
      initial: { name, description: "", color: leastUsedTaskLabelColor(canonical) },
      focusDescription: false,
    });
  }

  function saveEditor(fields: LabelFields) {
    if (!editor) return;
    setEditor(null);
    setNotice("");
    const { label, initial } = editor;
    if (!label) {
      const { confirmed } = createTaskLabelOptimistically(session, {
        ...fields,
        actorAccountId: currentAccountId ?? undefined,
      });
      void confirmed.catch(reportFailure);
      return;
    }
    if (
      fields.name === initial.name &&
      fields.description === initial.description &&
      fields.color === initial.color
    )
      return;
    update({
      id: label.id,
      ...(fields.name !== initial.name && { name: fields.name }),
      ...(fields.description !== initial.description && { description: fields.description }),
      ...(fields.color !== initial.color && { color: fields.color }),
    });
  }

  function merge(source: TaskLabelRow, target: TaskLabelRow) {
    sectionRef.current?.focus();
    setEditor(null);
    setNotice("");
    mergeAction.merge(source, target);
  }

  const editForm = editor && (
    <WorkspaceLabelEditor
      key={editor.label?.id ?? "create"}
      initial={editor.initial}
      creating={!editor.label}
      focusDescription={editor.focusDescription}
      findDuplicate={(name) =>
        canonical.find(
          (label) => label.id !== editor.label?.id && label.nameKey === taskLabelNameKey(name),
        )
      }
      onMerge={
        editor.label
          ? (target) => {
              if (editor.label) merge(editor.label, target);
            }
          : undefined
      }
      onCancel={() => setEditor(null)}
      onSave={saveEditor}
    />
  );

  if (!isReady)
    return (
      <p role="status" className="text-body text-fg-muted">
        Loading labels…
      </p>
    );

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-label="Workspace labels"
      className="flex flex-col gap-1.5 outline-none"
      onKeyDown={(event) => {
        if (!mergeAction.undo || event.defaultPrevented || isTaskComposingKey(event)) return;
        if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
        if (event.key.toLowerCase() !== "z" || isEditableShortcutTarget(event.target)) return;
        event.preventDefault();
        mergeAction.undo();
      }}
    >
      <div className="flex items-center justify-end gap-2">
        <div className="relative max-w-44 min-w-0 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-fg-subtle"
          />
          <Input
            type="search"
            aria-label="Filter labels"
            placeholder="Filter labels"
            value={filter}
            className="h-7 rounded-capsule bg-fill-regular pr-7 pl-8 text-label ring-0 [&::-webkit-search-cancel-button]:hidden"
            onChange={(event) => setFilter(event.currentTarget.value)}
          />
          {filter && (
            <Button
              type="button"
              variant="ghost"
              size="small"
              iconOnly
              aria-label="Clear filter"
              className="absolute top-1 right-1 size-5 rounded-capsule"
              onClick={() => setFilter("")}
            >
              <X aria-hidden="true" className="size-3" />
            </Button>
          )}
        </div>
        <Button
          type="button"
          variant="accent"
          size="small"
          onClick={() => startCreate()}
          disabled={atCapacity}
        >
          <Plus aria-hidden="true" className="size-3" /> New label
        </Button>
      </div>
      {atCapacity && (
        <p className="m-0 text-label text-fg-muted">{WORKSPACE_TASK_LABEL_LIMIT_MESSAGE}</p>
      )}
      {editor && !editor.label && editForm}
      {matching.length > 0 && (
        <>
          <div aria-hidden="true" className={cn(ROW_GRID, "h-6 text-label text-fg-subtle")}>
            <span className="col-start-4 text-right max-sm:col-start-3">Tasks</span>
            <span className="truncate">Last changed</span>
          </div>
          <ul className="m-0 list-none p-0">
            {matching.map((label) => {
              const count = counts.get(label.id) ?? 0;
              const editorOpen = editor?.label?.id === label.id;
              const editorFor = (focusDescription: boolean) =>
                setEditor({ initial: label, label, focusDescription });
              const author =
                label.updatedBy === currentAccountId ? "You" : memberNames.get(label.updatedBy);
              return (
                <li key={label.id} aria-label={label.name}>
                  {editorOpen ? (
                    editForm
                  ) : (
                    <div className={cn(ROW_GRID, "min-h-9 rounded-row hover:bg-fill-faint")}>
                      <Popover
                        open={colorOpen === label.id}
                        onOpenChange={(open) => setColorOpen(open ? label.id : null)}
                      >
                        <PopoverTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="small"
                            iconOnly
                            aria-label={`Color of ${label.name}: ${labelColorName(label.color)}`}
                            className="size-6"
                          >
                            <TaskLabelDot color={label.color} />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent
                          align="start"
                          aria-label={`Color of ${label.name}`}
                          className="w-auto p-2"
                        >
                          <LabelColorPalette
                            grid
                            color={label.color}
                            onChange={(color) => {
                              setColorOpen(null);
                              update({ id: label.id, color });
                            }}
                          />
                        </PopoverContent>
                      </Popover>
                      <button
                        type="button"
                        title={label.name}
                        onClick={() => editorFor(false)}
                        className={cn(CELL_BUTTON, "font-medium")}
                      >
                        {label.name}
                      </button>
                      <button
                        type="button"
                        title={label.description || "Add when to use it"}
                        onClick={() => editorFor(true)}
                        className={cn(
                          CELL_BUTTON,
                          "text-label text-fg-muted",
                          !label.description && "text-fg-subtle",
                          "max-sm:col-span-full max-sm:row-start-2 max-sm:pl-9",
                        )}
                      >
                        {label.description || "Add when to use it"}
                      </button>
                      <Link
                        {...workspaceLabelTasksLink(workspace.id, label.id)}
                        aria-label={`${count} ${count === 1 ? "Task" : "Tasks"} with ${label.name}`}
                        className="rounded-row text-right text-label text-fg-muted tabular-nums outline-none hover:underline focus-visible:ring-2 focus-visible:ring-line-focus"
                      >
                        {count}
                      </Link>
                      <time
                        dateTime={new Date(label.updatedAt).toISOString()}
                        title={new Date(label.updatedAt).toLocaleString()}
                        className={MEMBER_DATE}
                      >
                        {author && author + ", "}
                        {formatTaskDetailDate(label.updatedAt)}
                      </time>
                      <WorkspaceLabelActions
                        label={label}
                        activeLabels={active}
                        taskCount={count}
                        onRename={() => editorFor(false)}
                        onColor={() => setColorOpen(label.id)}
                        onMerge={(target) => merge(label, target)}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {!editor && matching.length === 0 && (
        <div className="mt-32 flex flex-col items-center gap-3 text-center">
          <p className="m-0 text-body text-fg-muted">
            {query ? `No active label matches "${query}".` : "No labels yet"}
          </p>
          {query && (
            <Button
              type="button"
              variant="secondary"
              size="small"
              disabled={atCapacity}
              onClick={() => startCreate(query)}
            >
              {`Create "${query}"`}
            </Button>
          )}
        </div>
      )}
      {mergeAction.notice && (
        <TaskUndoToast
          notice={mergeAction.notice}
          onUndo={() => mergeAction.undo?.()}
          onDismiss={mergeAction.dismiss}
        />
      )}
      {notice && (
        <div
          role="alert"
          className="absolute bottom-6 left-1/2 z-(--z-overlay) flex -translate-x-1/2 items-center gap-2 rounded-card bg-surface-popover px-3 py-2 text-body text-danger shadow-overlay ring-1 ring-line-overlay"
        >
          {notice}
          <Button
            type="button"
            variant="ghost"
            size="small"
            iconOnly
            aria-label="Dismiss notice"
            onClick={() => setNotice("")}
          >
            <X aria-hidden="true" className="size-3" />
          </Button>
        </div>
      )}
    </section>
  );
}
