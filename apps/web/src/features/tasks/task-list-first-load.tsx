import { Button, cn, EmptyPage } from "../../ui/index.ts";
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
const EMPTY_LIST = {
  filters: { title: "No Tasks match these filters", action: "clear" },
  "deleted-label": { title: "This View looks for a deleted label", action: "clear" },
  mine: { title: "No Tasks assigned to you yet", action: "all" },
  project: { title: "No Tasks in this Project yet", action: undefined },
  view: { title: "No Tasks here right now", action: "all" },
} as const;

/** Says why a list that has Tasks somewhere shows none. */
export function emptyTaskListReason(list: {
  readonly labelMissing: boolean;
  readonly hasFilters: boolean;
  readonly isProjectList: boolean;
  readonly viewId: string;
}): keyof typeof EMPTY_LIST {
  if (list.labelMissing) return "deleted-label";
  if (list.hasFilters) return "filters";
  if (list.isProjectList) return "project";
  return list.viewId === "mine" ? "mine" : "view";
}

export function TaskListEmptyState({
  reason,
  onClearFilters,
  onShowAll,
}: {
  readonly reason: keyof typeof EMPTY_LIST;
  readonly onClearFilters: () => void;
  readonly onShowAll: () => void;
}) {
  const { title, action } = EMPTY_LIST[reason];
  return (
    <section
      aria-label="No matching Tasks"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-10 pb-16 text-center"
    >
      <div>
        <p className="m-0 text-body font-medium text-fg">{title}</p>
        {reason === "deleted-label" && (
          <p className="m-0 text-body text-fg-muted">Pick another label, or clear the filter.</p>
        )}
      </div>
      {action && (
        <button
          type="button"
          onClick={action === "clear" ? onClearFilters : onShowAll}
          className="h-7.5 cursor-pointer rounded-capsule border-0 bg-fill-regular px-3.5 text-label font-medium text-fg hover:bg-fill-strong"
        >
          {action === "clear" ? "Clear filters" : "Show all tasks"}
        </button>
      )}
    </section>
  );
}

export function WorkspaceTaskListEmptyView({
  onNewTask,
  notice,
  onUndo,
  onDismiss,
}: {
  onNewTask: (() => void) | undefined;
  notice: TaskToastNotice | null;
  onUndo: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="relative flex min-h-0 w-full flex-1 flex-col">
      <EmptyPage
        art="tasks"
        title="What needs to be done?"
        detail="Write it down, then hand it to someone, a Bot or an agent."
      >
        {onNewTask && (
          <Button type="button" variant="primary" onClick={onNewTask}>
            New Task
          </Button>
        )}
      </EmptyPage>
      {notice && <TaskUndoToast notice={notice} onUndo={onUndo} onDismiss={onDismiss} />}
    </div>
  );
}
