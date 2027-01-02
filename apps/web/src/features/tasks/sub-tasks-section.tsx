import type { SubjectUpdate } from "@sigo/comments/contract";
import type { CreateTasksOptimisticallyInput } from "@sigo/tasks/client";
import {
  findTaskStatusByRole,
  resolveTaskStatus,
  selectVisibleSubTasks,
  selectTaskDisposition,
  type MoveTaskPositionInput,
  type SubTaskProgress,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import {
  type Workspace,
  type WorkspaceMember,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps } from "react";

import { DragSurface } from "../../ui/drag-and-drop.tsx";
import { Button } from "../../ui/index.ts";
import { SubTaskCreation } from "./sub-task-creation.tsx";
import { useHideCompletedSubTasks, writeHideCompletedSubTasks } from "./sub-task-preferences.ts";
import { SubTaskProgressChip } from "./sub-task-progress-chip.tsx";
import { SubTaskRow } from "./sub-task-row.tsx";
import type { NewTaskDraft } from "./task-draft-storage.ts";
import { TaskStatusGlyph } from "./task-glyphs.tsx";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import { taskRowSigns } from "./task-news.tsx";
import type { WaitingTasks } from "./task-waiting.tsx";
import { useSubTaskMoves } from "./use-sub-task-moves.ts";
import { formatTaskRef } from "./use-task-detail-layout.ts";
import type { NewTaskSubmit } from "./use-task-submission.ts";

export function SubTasksSection({
  parent,
  childrenByParent,
  progressByParent,
  waitingByTask,
  statuses,
  updates,
  projects,
  members,
  workspace,
  serviceOrigin,
  currentAccountId,
  labels,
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
  readonly waitingByTask?: WaitingTasks | undefined;
  readonly statuses: readonly TaskStatusRow[];
  /** What this person has not read, by Task. */
  readonly updates?: ReadonlyMap<string, SubjectUpdate> | undefined;
  readonly projects: readonly WorkspaceProject[];
  readonly members: readonly WorkspaceMember[];
  readonly workspace: Workspace;
  readonly serviceOrigin: string;
  readonly currentAccountId: string | null;
  readonly labels?: WorkspaceTaskLabels | undefined;
  readonly canMutate: boolean;
  readonly now: number;
  readonly composerOpen: boolean;
  readonly onComposerOpenChange: (open: boolean) => void;
  readonly onOpenTask: (task: TaskRow) => void;
  readonly onCreate: NewTaskSubmit;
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
  const [expandedRows, setExpandedRows] = useState(
    () => new Set([...(initialExpandedRows ?? []), ...(revealedTaskIds ?? [])]),
  );
  const hidePreference = useHideCompletedSubTasks();
  const [hideOverride, setHideOverride] = useState<boolean | null>(
    revealedTaskIds ? false : (initialHideCompleted ?? null),
  );
  const hideCompleted = hideOverride ?? hidePreference;
  if (revealedTaskIds !== previousReveal) {
    setPreviousReveal(revealedTaskIds);
    if (revealedTaskIds) {
      setExpanded(true);
      setExpandedRows(new Set([...expandedRows, ...revealedTaskIds]));
      setHideOverride(false);
    } else {
      setHideOverride(null);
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
  const { rows, hidden } = selectVisibleSubTasks(
    parent.id,
    childrenByParent,
    expandedRows,
    statuses,
    hideCompleted,
  );
  const moves = useSubTaskMoves({
    childrenByParent,
    visibleRows: rows,
    moveTask: canMutate ? onMove : undefined,
  });
  if (!canMutate && !hasChildren) return null;
  const acceptedStatus = findTaskStatusByRole(statuses, "accepted");
  const showAcceptancePrompt =
    acceptedStatus && selectTaskDisposition(childrenByParent, parent, statuses).canAccept;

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

  function toggleChild(id: string) {
    const next = new Set(expandedRows);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpandedRows(next);
  }

  const Chevron = showingChildren ? ChevronDown : ChevronRight;
  const showComposer = canMutate && composerOpen;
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
          <SubTaskProgressChip progress={progressByParent.get(parent.id)} statuses={statuses} />
          <span className="flex-1" />
          <Button
            variant="ghost"
            size="small"
            aria-pressed={hideCompleted}
            onClick={() => {
              const persisted = writeHideCompletedSubTasks(!hideCompleted);
              setHideOverride(persisted ? null : !hideCompleted);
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
          // Its sign stands under the text above it.
          className="-ml-2.5 text-fg-muted"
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
        <DragSurface
          onStart={moves.surface.onStart}
          onMove={moves.surface.onMove}
          onEnd={moves.surface.onEnd}
          overlay={(id) => {
            const task = rows.find(({ row }) => row.id === id)?.row;
            return (
              task && (
                <div
                  inert
                  className="pointer-events-none flex min-h-8.5 w-fit max-w-full items-center gap-2 rounded-inner bg-surface-popover px-2 text-body text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
                >
                  <TaskStatusGlyph
                    status={resolveTaskStatus(
                      task.statusId,
                      new Map(statuses.map((status) => [status.id, status])),
                    )}
                    statuses={statuses}
                  />
                  <span className="text-fg-subtle tabular-nums">{task.identifier}</span>
                  <span className="truncate">{task.title}</span>
                </div>
              )
            );
          }}
        >
          {rows.map(({ row, depth }) => (
            <SubTaskRow
              key={row.id}
              task={row}
              {...taskRowSigns(updates?.get(row.id))}
              move={moves.forRow(row)}
              highlighted={revealedTaskIds?.includes(row.id)}
              statuses={statuses}
              members={members}
              progress={progressByParent.get(row.id)}
              waitingOn={waitingByTask?.get(row.id)}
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
        </DragSurface>
      )}
      {canMutate && (
        <SubTaskCreation
          parent={parent}
          childTasks={children}
          statuses={statuses}
          members={members}
          projects={projects}
          workspace={workspace}
          serviceOrigin={serviceOrigin}
          currentAccountId={currentAccountId}
          initialDraft={initialComposerDraft}
          composerOpen={composerOpen}
          onComposerOpenChange={onComposerOpenChange}
          onReturnFocus={closedFocus}
          onCreate={onCreate}
          onCreateBatch={onCreateBatch}
          onExpandRows={(ids) => setExpandedRows((previous) => new Set([...previous, ...ids]))}
          labels={labels}
          getToken={getToken}
        />
      )}
    </section>
  );
}
