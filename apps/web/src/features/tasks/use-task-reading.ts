import { markTaskUpdatesReadOptimistically } from "@sigo/tasks/client";
import type { TaskUpdate } from "@sigo/tasks/contract";
import { useTaskUpdates } from "@sigo/tasks/headless";
import { useEffect, useRef, useState } from "react";

import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/**
 * Reads what is new on a Task while its page is on the screen, on every device of the person (decision
 * 0215). It gives the first comment that was new when the page opened, for as long as the page is there.
 */
export function useTaskReading(taskId: string, commentsKnown: boolean): string | undefined {
  const { session, currentAccountId, syncStatus } = useWorkspaceTasksSession();
  const update = useTaskUpdates(session).get(taskId);
  const [firstNewId] = useState(() => update?.firstCommentId ?? undefined);
  const readThrough = useRef(0);
  const canRead = currentAccountId !== null && syncStatus !== "upgrade-required";

  useEffect(() => {
    if (!update || !commentsKnown || !canRead) return;
    function read(news: TaskUpdate) {
      // A row that comes back after a refusal is not sent again.
      if (document.visibilityState !== "visible" || news.through <= readThrough.current) return;
      readThrough.current = news.through;
      void markTaskUpdatesReadOptimistically(session, [news]).confirmed.catch(() => undefined);
    }
    const onChange = () => read(update);
    onChange();
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, [session, update, commentsKnown, canRead]);

  return firstNewId;
}
