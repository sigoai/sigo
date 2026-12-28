import { queryKeys } from "@sigo/state/react";
import { listTaskEvents } from "@sigo/tasks/client";
import type { TaskActivityEntry, TaskRow } from "@sigo/tasks/contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

export interface TaskActivityEvents {
  /** Undefined until they are known. */
  readonly events: readonly TaskActivityEntry[] | undefined;
  readonly problem?: "offline" | "failed" | undefined;
  readonly retry: () => void;
}

/**
 * What happened to a Task. The replica does not have it, so it comes from the Service, again after
 * each change of the Task itself or of its sub-tasks, and not after changes elsewhere in the Workspace.
 */
export function useTaskActivityEvents(
  task: TaskRow,
  subTaskIds: string,
  override: readonly TaskActivityEntry[] | undefined,
): TaskActivityEvents {
  const { serviceOrigin, workspace, session, syncStatus, isOffline } = useWorkspaceTasksSession();
  const enabled = override === undefined && !isOffline;
  const { data, isError, refetch } = useQuery({
    queryKey: queryKeys.service(
      serviceOrigin,
      "workspaces",
      workspace.id,
      "tasks",
      task.id,
      "events",
    ),
    queryFn: () => listTaskEvents(session, task.id),
    enabled,
    // The Task may have changed while its page was closed.
    staleTime: 0,
    retry: false,
  });

  const synced = syncStatus === "synced";
  const known = useRef({ task, subTaskIds, synced });
  useEffect(() => {
    const before = known.current;
    known.current = { task, subTaskIds, synced };
    const caughtUp = synced && !before.synced;
    if (before.task === task && before.subTaskIds === subTaskIds && !caughtUp) return;
    if (enabled) void refetch();
  }, [task, subTaskIds, synced, enabled, refetch]);

  const events = override ?? data;
  return {
    events,
    problem: events ? undefined : isOffline ? "offline" : isError ? "failed" : undefined,
    retry: () => void refetch(),
  };
}
