import {
  formatWaitingOn,
  selectOpenBlockers,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { useWorkspaceTaskRelations } from "@sigo/tasks/headless";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { Hourglass } from "lucide-react";
import { useMemo } from "react";

import { cn } from "../../ui/index.ts";

/** The Tasks that each open Task waits on now, by its id. */
export type WaitingTasks = ReadonlyMap<string, readonly TaskRow[]>;

export function useWaitingTasks(
  session: WorkspaceSyncSession,
  tasks: readonly TaskRow[],
  statuses: readonly TaskStatusRow[],
): WaitingTasks {
  const relations = useWorkspaceTaskRelations(session);
  // Scans the whole replica, and the rows of a long list compare this map by identity.
  return useMemo(
    () => selectOpenBlockers(tasks, statuses, relations),
    [tasks, statuses, relations],
  );
}

export function waitingLabel(blockers: readonly TaskRow[]): string {
  return formatWaitingOn(blockers.map((task) => task.identifier ?? task.title));
}

/** An hourglass with how many Tasks hold this one, in the gray of the other facts (Decision 0072). */
export function TaskWaitingMark({
  blockers,
  className,
}: {
  readonly blockers: readonly TaskRow[] | undefined;
  readonly className?: string;
}) {
  if (!blockers || blockers.length === 0) return null;
  const label = waitingLabel(blockers);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-slot="task-waiting"
      className={cn(
        "inline-flex h-5 flex-none items-center gap-0.75 text-label text-fg-muted tabular-nums",
        className,
      )}
    >
      <Hourglass aria-hidden="true" className="size-3.25" strokeWidth={1.5} />
      {blockers.length}
    </span>
  );
}
