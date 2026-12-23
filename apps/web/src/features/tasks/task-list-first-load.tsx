import { cn } from "../../ui/index.ts";
import { TaskUndoToast } from "./task-undo-toast.tsx";
import type { TaskToastNotice } from "./workspace-tasks-sync-context.tsx";

const FIRST_LOAD_SKELETON_WIDTHS = [
  "w-3/5",
  "w-1/2",
  "w-2/3",
  "w-2/5",
  "w-7/12",
  "w-5/12",
] as const;

/** First-open progress state for a Workspace with an empty local replica (zero spinners, Decision 0124). */
export function TaskListFirstLoad({
  workspaceName,
  loadProgress,
}: {
  readonly workspaceName: string;
  readonly loadProgress: { readonly loaded: number; readonly total: number } | null | undefined;
}) {
  const loaded = loadProgress?.loaded ?? 0;
  const total = loadProgress?.total ?? 0;
  const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 12;
  const countCopy =
    total > 0
      ? `${loaded.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} Tasks`
      : "Preparing local copy";

  return (
    <section
      aria-label="Getting Tasks ready"
      aria-busy="true"
      className="flex min-h-0 w-full flex-1 flex-col gap-3.5 px-4 pt-4 pb-5"
    >
      <div
        role="progressbar"
        aria-label="Tasks downloaded to this device"
        aria-valuemin={0}
        aria-valuemax={total > 0 ? total : 100}
        aria-valuenow={total > 0 ? loaded : percent}
        className="flex flex-col gap-2 pb-1.5"
      >
        <div className="flex items-baseline gap-2 text-body">
          <span className="font-medium text-fg">Getting {workspaceName} ready on this device</span>
          <span className="flex-1" />
          <span className="text-label text-fg-subtle tabular-nums">{countCopy}</span>
        </div>
        <span
          aria-hidden="true"
          className="block h-1 overflow-hidden rounded-capsule bg-fill-regular"
        >
          <span
            className="block h-full rounded-capsule bg-accent transition-[width] duration-150"
            style={{ width: `${String(percent)}%` }}
          />
        </span>
      </div>
      {FIRST_LOAD_SKELETON_WIDTHS.map((widthClass) => (
        <div key={widthClass} className="flex items-center gap-2.5">
          <span className="size-3.5 flex-none rounded-capsule bg-fill-regular" />
          <span className="h-2.5 w-11 flex-none rounded-capsule bg-fill-regular" />
          <span className={cn("h-2.5 rounded-capsule bg-fill-regular", widthClass)} />
        </div>
      ))}
    </section>
  );
}

/** Empty state for filtered/project task lists. */
export function TaskListEmptyState({
  isProjectList,
  hasFilters,
  scope,
  onClearFilters,
  onShowAll,
}: {
  readonly isProjectList: boolean;
  readonly hasFilters: boolean;
  readonly scope: string;
  readonly onClearFilters: () => void;
  readonly onShowAll: () => void;
}) {
  return (
    <section
      aria-label="No matching Tasks"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-10 pb-16 text-center"
    >
      <p className="m-0 text-body font-medium text-fg">
        {isProjectList && !hasFilters
          ? "No Tasks in this Project yet"
          : scope === "mine" && !hasFilters
            ? "No Tasks assigned to you yet"
            : "No Tasks match these filters"}
      </p>
      {hasFilters ? (
        <button
          type="button"
          onClick={onClearFilters}
          className="h-7.5 cursor-pointer rounded-capsule border-0 bg-fill-regular px-3.5 text-label font-medium text-fg hover:bg-fill-strong"
        >
          Clear filters
        </button>
      ) : scope === "mine" ? (
        <button
          type="button"
          onClick={onShowAll}
          className="h-7.5 cursor-pointer rounded-capsule border-0 bg-fill-regular px-3.5 text-label font-medium text-fg hover:bg-fill-strong"
        >
          Show all tasks
        </button>
      ) : null}
    </section>
  );
}

export function WorkspaceTaskListEmptyState({
  workspaceName,
  solo,
  onNewTask,
}: {
  readonly workspaceName: string;
  readonly solo: boolean;
  readonly onNewTask?: (() => void) | undefined;
}) {
  const emptyHint = solo
    ? "Only you can see this Workspace. Capture the work and delegate it to your Bots. Invite people when you want to share it."
    : "Capture the work for this Workspace and assign Task owners to track progress.";
  return (
    <section
      aria-label="No Tasks"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3.5 px-10 pb-24 text-center"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" className="size-10 text-fg-subtle">
        <circle
          cx="8"
          cy="8"
          r="6.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.6"
          strokeDasharray="1.4 1.1"
        />
      </svg>
      <div className="flex max-w-100 flex-col gap-1.5">
        <h2 className="m-0 text-title-lg font-semibold text-fg">No Tasks in {workspaceName} yet</h2>
        <p className="m-0 text-body text-fg-muted">{emptyHint}</p>
      </div>
      {onNewTask && (
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={onNewTask}
            className="h-8.5 cursor-pointer rounded-capsule border-0 bg-fill-primary px-4 text-body font-semibold text-fg-on-primary outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            New Task
          </button>
        </div>
      )}
    </section>
  );
}

export function WorkspaceTaskListEmptyView({
  workspaceName,
  solo,
  onNewTask,
  notice,
  onUndo,
  onDismiss,
}: {
  workspaceName: string;
  solo: boolean;
  onNewTask: (() => void) | undefined;
  notice: TaskToastNotice | null;
  onUndo: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="relative flex min-h-0 w-full flex-1 flex-col">
      <WorkspaceTaskListEmptyState
        workspaceName={workspaceName}
        solo={solo}
        onNewTask={onNewTask}
      />
      {notice && <TaskUndoToast notice={notice} onUndo={onUndo} onDismiss={onDismiss} />}
    </div>
  );
}
