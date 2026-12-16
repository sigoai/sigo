import {
  createTaskLabelOptimistically,
  editTaskLabelGroupsOptimistically,
  taskLabelGroupsCollectionDescriptor,
  taskLabelsCollectionDescriptor,
  tasksCollectionDescriptor,
} from "@sigo/tasks/client";
import {
  resolveTaskLabel,
  resolveTaskLabels,
  type TaskLabelGroupRow,
  type TaskLabelRow,
  type TaskRow,
} from "@sigo/tasks/contract";
import { useWorkspaceSyncCollection } from "@sigo/workspaces/headless";
import { Plus, Tag } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";

import {
  cn,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  Popover,
  PopoverContent,
} from "../../ui/index.ts";
import { PopoverAnchor } from "../../ui/popover.tsx";
import { taskLabelRecentStore } from "./task-draft-storage.ts";
import { TASK_LABEL_CHIP_CLASS, TaskLabelChip, TaskLabelDot } from "./task-label-chip.tsx";
import { startTaskLabelEdit, type TaskLabelEdit } from "./task-label-edit.ts";
import { TaskLabelPicker } from "./task-label-picker.tsx";
import { suggestTaskLabelIds, type TaskLabelSuggestionContext } from "./task-label-suggestions.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

export interface WorkspaceTaskLabels {
  readonly isReady?: boolean;
  readonly vocabulary: readonly TaskLabelRow[];
  readonly groups: ReadonlyMap<string, TaskLabelGroupRow>;
  readonly addStarterLabels: () => void;
  readonly byId: ReadonlyMap<string, TaskLabelRow>;
  suggest(context: TaskLabelSuggestionContext): readonly string[];
  readonly recent: () => readonly string[];
  readonly recordRecent: (ids: readonly string[]) => void;
  create(name: string): string;
  startEdit(task: TaskRow): TaskLabelEdit;
}

export function useWorkspaceTaskLabels(): WorkspaceTaskLabels {
  const { session, currentAccountId, workspaceKey, workspace, serviceOrigin, recordWorkspaceUndo } =
    useWorkspaceTasksSession();
  const { items, isReady } = useWorkspaceSyncCollection(session, taskLabelsCollectionDescriptor);
  const { items: groupRows, isReady: groupsReady } = useWorkspaceSyncCollection(
    session,
    taskLabelGroupsCollectionDescriptor,
  );
  const groups = useMemo(() => new Map(groupRows.map((group) => [group.id, group])), [groupRows]);

  const recent = taskLabelRecentStore(serviceOrigin, workspace.id, currentAccountId);
  const byId = new Map(items.map((label) => [label.id, label]));

  return {
    suggest: (context) =>
      suggestTaskLabelIds(items, session.getCollection(tasksCollectionDescriptor).list(), context),
    recent: () =>
      recent.read().flatMap((id) => {
        const label = resolveTaskLabel(id, byId);
        return label?.archivedAt === null ? [label.id] : [];
      }),
    recordRecent: recent.record,
    create(name) {
      const handle = createTaskLabelOptimistically(session, {
        name,
        actorAccountId: currentAccountId ?? undefined,
      });
      void handle.confirmed.catch(() => {
        // Workspace sync reports the rejection and removes the optimistic label.
      });
      return handle.id;
    },
    isReady: isReady && groupsReady,
    groups,
    addStarterLabels() {
      void editTaskLabelGroupsOptimistically(session, { kind: "starter" }, currentAccountId).catch(
        () => {
          // Workspace sync reports the rejected addition.
        },
      );
    },
    vocabulary: items,
    byId,
    startEdit(task) {
      return startTaskLabelEdit({
        session,
        task,
        currentAccountId,
        workspaceKey,
        recordWorkspaceUndo,
        recordRecent: recent.record,
      });
    },
  };
}

export function TaskLabelControls({
  task,
  labels,
  canMutate,
  mode,
  excludedLabelId,
  open,
  onOpenChange,
}: {
  readonly task: TaskRow;
  readonly labels: WorkspaceTaskLabels;
  readonly canMutate: boolean;
  readonly mode: "row" | "wide" | "narrow";
  readonly excludedLabelId?: string | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const edit = useRef<TaskLabelEdit | null>(null);
  useEffect(() => {
    if (!open || !canMutate) return;
    return () => finishTaskLabelEdit(edit);
  }, [open, canMutate, task.id]);
  useEffect(() => {
    // Radix can keep the popover mounted during a fast close and reopen.
    if (open && canMutate) inputRef.current?.focus();
  }, [open, canMutate]);
  const assigned = resolveTaskLabels(task.labelIds, labels.byId, labels.groups);
  const isRow = mode === "row";
  const isWide = mode === "wide";
  const displayLabels = excludedLabelId
    ? assigned.filter(({ id }) => id !== excludedLabelId)
    : assigned;
  const shown = isRow ? displayLabels.slice(0, 2) : displayLabels;
  const extra = isRow ? displayLabels.slice(2) : [];
  if (shown.length === 0 && !canMutate) return null;

  function openFrom(button: HTMLButtonElement) {
    opener.current = button;
    onOpenChange(true);
  }

  function changeOpen(next: boolean) {
    if (!next) finishTaskLabelEdit(edit);
    onOpenChange(next);
  }

  function currentEdit() {
    edit.current ??= labels.startEdit(task);
    return edit.current;
  }

  const chips = shown.map((label) => (
    <TaskLabelChip
      key={label.id}
      label={label}
      narrow={!isRow}
      {...(canMutate && { open, onClick: openFrom })}
    />
  ));
  const changeButton = canMutate && !isRow && (
    <button
      type="button"
      aria-label="Change labels"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-keyshortcuts="L"
      title="Change labels (L)"
      onClick={(event) => openFrom(event.currentTarget)}
      className={cn(
        "inline-flex h-6.5 cursor-pointer items-center justify-center gap-1.5 rounded-inner border-0 bg-transparent px-2 text-label text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
        isWide && "size-7",
        !isWide && TASK_LABEL_CHIP_CLASS,
      )}
    >
      {isWide ? (
        <Plus aria-hidden="true" className="size-3" />
      ) : (
        <Tag aria-hidden="true" className="size-3" />
      )}
      {mode === "narrow" && shown.length === 0 && "Labels"}
    </button>
  );

  const body = (
    <span
      data-slot="task-labels"
      className={cn(
        "flex min-w-0 items-center gap-1.5",
        isRow && "shrink-2",
        !isRow && "flex-wrap",
        isWide && "w-full flex-col items-stretch gap-1",
        isRow && shown.length === 0 && "absolute end-14 size-0",
      )}
    >
      {isWide && (
        <span className="flex h-7 items-center justify-between text-label text-fg-subtle">
          Labels
          {changeButton}
        </span>
      )}
      {isWide ? <span className="flex min-w-0 flex-wrap gap-1.5">{chips}</span> : chips}
      {!isWide && changeButton}
      {extra.length > 0 && <MoreTaskLabels labels={extra} />}
    </span>
  );
  if (!canMutate || (isRow && shown.length === 0 && !open)) return body;
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverAnchor asChild>{body}</PopoverAnchor>
      <PopoverContent
        variant="bare"
        aria-label="Labels"
        side={isWide ? "left" : "bottom"}
        align={isRow ? "end" : "start"}
        sideOffset={8}
        className="task-label-picker-panel max-w-[calc(100dvw-2rem)]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (
            !opener.current &&
            document.activeElement instanceof HTMLElement &&
            document.activeElement !== inputRef.current
          ) {
            opener.current = document.activeElement;
          }
          inputRef.current?.focus();
        }}
        onInteractOutside={() => {
          opener.current = null;
        }}
        onCloseAutoFocus={(event) => {
          if (inputRef.current?.isConnected) {
            event.preventDefault();
            inputRef.current.focus();
            return;
          }
          if (opener.current?.isConnected) {
            event.preventDefault();
            opener.current.focus();
          }
          opener.current = null;
        }}
      >
        {open && (
          <TaskLabelPicker
            labels={labels.vocabulary}
            groups={labels.groups}
            onAddStarterLabels={labels.addStarterLabels}
            assigned={assigned}
            getSuggestions={() =>
              labels.suggest({
                title: task.title,
                taskId: task.id,
                projectId: task.projectId,
                parentId: task.parentTaskId,
                selectedIds: assigned.map(({ id }) => id),
              })
            }
            getRecent={labels.recent}
            inputRef={inputRef}
            onToggle={(id, add) => currentEdit().toggle(id, add)}
            onCreate={(name) => currentEdit().create(name)}
            onRestore={(label) => currentEdit().restore(label.id)}
            onEscape={() => changeOpen(false)}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

function finishTaskLabelEdit(edit: { current: TaskLabelEdit | null }): void {
  const current = edit.current;
  edit.current = null;
  current?.finish();
}

export function MoreTaskLabels({ labels }: { readonly labels: readonly TaskLabelRow[] }) {
  return (
    <HoverCard openDelay={0} closeDelay={0}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          className={cn(
            TASK_LABEL_CHIP_CLASS,
            "h-5 flex-none cursor-default px-1.5 tabular-nums outline-none hover:bg-fill-selected focus-visible:ring-2 focus-visible:ring-line-focus",
          )}
        >
          +{labels.length}
        </button>
      </HoverCardTrigger>
      <HoverCardContent align="end" className="w-auto max-w-70 min-w-33 px-3 py-1.5">
        <ul aria-label="Additional labels" className="m-0 list-none p-0">
          {labels.map((label) => (
            <li key={label.id} className="flex items-center gap-2 py-1 text-label">
              <TaskLabelDot color={label.color} archived={label.archivedAt !== null} />
              <span className={label.archivedAt === null ? undefined : "text-fg-subtle"}>
                {label.name}
              </span>
              {label.archivedAt !== null && <span className="sr-only">, archived</span>}
            </li>
          ))}
        </ul>
      </HoverCardContent>
    </HoverCard>
  );
}
