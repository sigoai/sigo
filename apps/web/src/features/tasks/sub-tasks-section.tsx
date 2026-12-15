import type { CreateTasksOptimisticallyInput } from "@sigo/tasks/client";
import {
  isStatusCategoryClosed,
  resolveSubTaskDefaults,
  selectTaskDisposition,
  type MoveTaskPositionInput,
  type SubTaskProgress,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import {
  uuidv7,
  type Workspace,
  type WorkspaceMember,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps } from "react";

import { Button } from "../../ui/index.ts";
import { NewTaskDialog, type NewTaskSubmitPayload } from "./new-task-dialog.tsx";
import { SubTaskComposer } from "./sub-task-composer.tsx";
import type { SelectedPastedSubTask } from "./sub-task-paste.ts";
import { readHideCompletedSubTasks, writeHideCompletedSubTasks } from "./sub-task-preferences.ts";
import { SubTaskProgressChip } from "./sub-task-progress-chip.tsx";
import { SubTaskRow } from "./sub-task-row.tsx";
import {
  clearNewTaskDraft,
  createBlankNewTaskDraft,
  readNewTaskDraft,
  writeNewTaskDraft,
  type NewTaskDraft,
} from "./task-draft-storage.ts";
import { useSubTaskMoves } from "./use-sub-task-moves.ts";
import { formatTaskRef } from "./use-task-detail-layout.ts";

interface TaskRowWithDepth {
  readonly row: TaskRow;
  readonly depth: number;
}

function visibleSubTasks(
  parentId: string,
  childrenByParent: ReadonlyMap<string, readonly TaskRow[]>,
  expanded: ReadonlySet<string>,
  closedStatuses: ReadonlySet<string>,
  hideCompleted: boolean,
) {
  const rows: TaskRowWithDepth[] = [];
  let hidden = 0;

  function visit(id: string, depth: number) {
    for (const child of childrenByParent.get(id) ?? []) {
      if (hideCompleted && closedStatuses.has(child.statusId)) {
        hidden += 1;
        continue;
      }
      rows.push({ row: child, depth });
      if (expanded.has(child.id)) visit(child.id, depth + 1);
    }
  }

  visit(parentId, 0);
  return { rows, hidden };
}

export function SubTasksSection({
  parent,
  childrenByParent,
  progressByParent,
  statuses,
  projects,
  members,
  workspace,
  serviceOrigin,
  currentAccountId,
  canMutate,
  now,
  composerOpen,
  onComposerOpenChange,
  onOpenTask,
  onCreate,
  onCreateBatch,
  onUpdate,
  onMove,
  getToken,
  revealedTaskIds,
  initialExpandedRows,
  initialHideCompleted,
  initialComposerDraft,
}: {
  readonly parent: TaskRow;
  readonly childrenByParent: ReadonlyMap<string, readonly TaskRow[]>;
  readonly progressByParent: ReadonlyMap<string, SubTaskProgress>;
  readonly statuses: readonly TaskStatusRow[];
  readonly projects: readonly WorkspaceProject[];
  readonly members: readonly WorkspaceMember[];
  readonly workspace: Workspace;
  readonly serviceOrigin: string;
  readonly currentAccountId: string | null;
  readonly canMutate: boolean;
  readonly now: number;
  readonly composerOpen: boolean;
  readonly onComposerOpenChange: (open: boolean) => void;
  readonly onOpenTask: (task: TaskRow) => void;
  readonly onCreate: (draft: NewTaskSubmitPayload) => void;
  readonly onCreateBatch: (batch: CreateTasksOptimisticallyInput) => void;
  readonly onMove?: ((input: MoveTaskPositionInput) => void) | undefined;
  readonly onUpdate: ComponentProps<typeof SubTaskRow>["onUpdate"];
  readonly getToken?: (() => Promise<string>) | undefined;
  readonly revealedTaskIds?: readonly string[] | undefined;
  readonly initialExpandedRows?: readonly string[] | undefined;
  readonly initialHideCompleted?: boolean | undefined;
  readonly initialComposerDraft?: NewTaskDraft | undefined;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const [previousReveal, setPreviousReveal] = useState(revealedTaskIds);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(true);
  const [expandedRows, setExpandedRows] = useState(() => new Set(initialExpandedRows));
  const [hideCompleted, setHideCompleted] = useState(
    () => initialHideCompleted ?? readHideCompletedSubTasks(),
  );
  const [dialogDraft, setDialogDraft] = useState<NewTaskDraft | null>(null);
  if (revealedTaskIds !== previousReveal) {
    setPreviousReveal(revealedTaskIds);
    if (revealedTaskIds) {
      setExpanded(true);
      setExpandedRows(new Set([...expandedRows, ...revealedTaskIds]));
      setHideCompleted(false);
    }
  }

  useEffect(() => {
    if (!revealedTaskIds) return;
    const section = sectionRef.current;
    const target = section?.querySelector('[data-conversion-highlight="true"]') ?? section;
    target?.scrollIntoView({ block: "nearest" });
  }, [revealedTaskIds]);

  const children = childrenByParent.get(parent.id) ?? [];
  const hasChildren = children.length > 0;
  const showingChildren = expanded || composerOpen;
  const { rows, hidden } = visibleSubTasks(
    parent.id,
    childrenByParent,
    expandedRows,
    new Set(
      statuses.filter((status) => isStatusCategoryClosed(status.category)).map(({ id }) => id),
    ),
    hideCompleted,
  );
  const moves = useSubTaskMoves({
    childrenByParent,
    visibleRows: rows,
    moveTask: canMutate ? onMove : undefined,
    expand: (id) => setExpandedRows((previous) => new Set(previous).add(id)),
  });
  if (!canMutate && !hasChildren) return null;
  const defaultStatusId = statuses.find((status) => status.isDefault)?.id;
  const acceptedStatus = statuses.find(({ anchor }) => anchor === "accepted");
  const showAcceptancePrompt =
    acceptedStatus && selectTaskDisposition(childrenByParent, parent, statuses).canAccept;

  function saveDraft(draft: NewTaskDraft) {
    writeNewTaskDraft(serviceOrigin, workspace.id, draft, parent.id);
  }

  function closedFocus() {
    requestAnimationFrame(() => addButtonRef.current?.focus());
  }

  function closeComposer() {
    onComposerOpenChange(false);
    closedFocus();
  }

  function openComposer() {
    setExpanded(true);
    onComposerOpenChange(true);
  }

  function create(draft: NewTaskSubmitPayload) {
    onCreate(draft);
    clearNewTaskDraft(serviceOrigin, workspace.id, parent.id);
  }

  function createBatch(rows: readonly SelectedPastedSubTask[], draft: NewTaskDraft) {
    const ids = new Map(rows.map(({ index }) => [index, uuidv7()]));
    const rowsWithChildren = new Set(expandedRows);
    const tasks = rows.map(({ index, title, parentIndex }) => {
      const id = ids.get(index);
      const internalParentId = parentIndex === null ? undefined : ids.get(parentIndex);
      if (internalParentId) rowsWithChildren.add(internalParentId);
      return {
        ...(id && { id }),
        title,
        parentTaskId: internalParentId ?? parent.id,
        ...(!internalParentId && {
          priority: draft.priority,
          ownerId: draft.ownerId,
        }),
      };
    });
    onCreateBatch({ tasks });
    setExpandedRows(rowsWithChildren);
  }

  function toggleChild(id: string) {
    const next = new Set(expandedRows);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpandedRows(next);
  }

  const Chevron = showingChildren ? ChevronDown : ChevronRight;
  const showComposer = canMutate && composerOpen;
  function readInitialDraft() {
    return (
      initialComposerDraft ??
      readNewTaskDraft(serviceOrigin, workspace.id, parent.id) ?? {
        ...createBlankNewTaskDraft(defaultStatusId),
        ...resolveSubTaskDefaults(
          parent,
          children.map((child) => child.ownerId),
          currentAccountId,
        ),
      }
    );
  }

  return (
    <section
      ref={sectionRef}
      aria-label="Sub-tasks"
      data-slot="sub-tasks-section"
      className="min-w-0"
    >
      {canMutate && onMove && (
        <p role="status" className="sr-only">
          {moves.announcement}
        </p>
      )}
      {hasChildren ? (
        <div className="flex min-h-7 items-center gap-1.5">
          <Button
            variant="ghost"
            size="small"
            aria-expanded={showingChildren}
            onClick={() => {
              setExpanded(!showingChildren);
              if (composerOpen) closeComposer();
            }}
            className="gap-2 px-1 text-fg-muted"
          >
            <Chevron aria-hidden="true" className="size-3" />
            Sub-tasks
          </Button>
          <SubTaskProgressChip progress={progressByParent.get(parent.id)} />
          <span className="flex-1" />
          <Button
            variant="ghost"
            size="small"
            aria-pressed={hideCompleted}
            onClick={() => {
              writeHideCompletedSubTasks(!hideCompleted);
              setHideCompleted(!hideCompleted);
            }}
            className="text-fg-muted aria-pressed:bg-fill-selected"
          >
            Hide completed
          </Button>
          {canMutate && (
            <Button
              ref={addButtonRef}
              variant="ghost"
              size="small"
              iconOnly
              onClick={openComposer}
              aria-label="Add sub-tasks"
              className="text-fg-muted"
            >
              <Plus aria-hidden="true" className="size-3.5" />
            </Button>
          )}
        </div>
      ) : canMutate && !showComposer ? (
        <Button
          ref={addButtonRef}
          variant="ghost"
          size="small"
          onClick={openComposer}
          className="text-fg-muted"
        >
          <Plus aria-hidden="true" className="size-3.5" />
          Add sub-tasks
        </Button>
      ) : null}
      {showAcceptancePrompt && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2.5 pt-0.5 pb-1 pl-5.5 text-body text-fg-muted"
        >
          <span>All sub-tasks are done.</span>
          {canMutate && (
            <Button
              variant="ghost"
              size="small"
              onClick={() =>
                onUpdate(
                  parent,
                  { statusId: acceptedStatus.id },
                  `${formatTaskRef(parent, workspace.key)} moved to ${acceptedStatus.name}`,
                )
              }
              className="bg-fill-regular text-fg"
            >
              Mark as {acceptedStatus.name}
            </Button>
          )}
        </div>
      )}
      {showingChildren && hasChildren && (
        <>
          {rows.map(({ row, depth }) => (
            <SubTaskRow
              key={row.id}
              task={row}
              move={moves.forRow(row)}
              highlighted={revealedTaskIds?.includes(row.id)}
              statuses={statuses}
              members={members}
              progress={progressByParent.get(row.id)}
              depth={depth}
              canMutate={canMutate}
              now={now}
              expanded={expandedRows.has(row.id)}
              onToggle={childrenByParent.has(row.id) ? () => toggleChild(row.id) : undefined}
              onOpenTask={onOpenTask}
              onUpdate={onUpdate}
            />
          ))}
          {hidden > 0 && (
            <p className="my-1 px-1 text-label text-fg-subtle">
              {hidden === 1
                ? "1 completed or canceled sub-task hidden"
                : `${String(hidden)} completed or canceled sub-tasks hidden`}
            </p>
          )}
        </>
      )}
      {showComposer && (
        <SubTaskComposer
          readInitialDraft={readInitialDraft}
          statuses={statuses}
          members={members}
          onDraftChange={saveDraft}
          onCreate={(draft) => create({ ...draft, parentTaskId: parent.id })}
          onCreateBatch={createBatch}
          onClose={closeComposer}
          onExpand={(draft) => {
            saveDraft(draft);
            onComposerOpenChange(false);
            setDialogDraft(draft);
          }}
        />
      )}
      {canMutate && dialogDraft && (
        <NewTaskDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setDialogDraft(null);
              closedFocus();
            }
          }}
          workspace={workspace}
          serviceOrigin={serviceOrigin}
          statuses={statuses}
          members={members}
          projects={projects}
          initialParent={parent}
          initialDraftOverride={dialogDraft}
          onCreate={create}
          getToken={getToken}
        />
      )}
    </section>
  );
}
