import { markTaskUpdatesReadOptimistically } from "@sigo/tasks/client";
import { useTaskUpdates } from "@sigo/tasks/headless";
import { useEffect, useRef, useState } from "react";

import { TAKES_OVER } from "./comment-place.ts";
import { READING_STARTS_MS } from "./keep-reading-place.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/** Whether somebody has started to read or write: they did something, or looked at the comments for a moment. */
function useReadingStarted(commentsKnown: boolean, onScreen: boolean): boolean {
  const [hasStarted, setHasStarted] = useState(false);
  useEffect(() => {
    if (!onScreen || hasStarted) return;
    const start = () => setHasStarted(true);
    const timer = commentsKnown ? setTimeout(start, READING_STARTS_MS) : undefined;
    for (const type of TAKES_OVER)
      window.addEventListener(type, start, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      for (const type of TAKES_OVER) window.removeEventListener(type, start, true);
    };
  }, [commentsKnown, onScreen, hasStarted]);
  return hasStarted;
}

/**
 * Reads what is new on a Task while its page is on the screen, on every device of the person (decision
 * 0215), and says where the new comments start.
 *
 * A visit begins when the page comes on the screen. It is still opening until the device has caught up with
 * the Service, so an update that comes with the catch-up was new when the page opened. What arrives later
 * in the visit does not move the line. The page goes to the line only the first time, and only while
 * nobody reads or writes there.
 */
export function useTaskReading(taskId: string, commentsKnown: boolean, onScreen: boolean) {
  const { session, currentAccountId, syncStatus, isOffline } = useWorkspaceTasksSession();
  const update = useTaskUpdates(session).get(taskId);
  const hasCaughtUp = syncStatus !== "connecting" || isOffline;
  const [visit, setVisit] = useState<{
    readonly isOpening: boolean;
    readonly isFirst: boolean;
    readonly firstNewId: string | undefined;
  }>({ isOpening: true, isFirst: true, firstNewId: undefined });
  const hasStarted = useReadingStarted(commentsKnown, onScreen);

  // During render, so that the first frame already has the line.
  const firstNewId = update?.firstCommentId ?? undefined;
  if (!onScreen && !visit.isOpening) setVisit({ ...visit, isOpening: true, isFirst: false });
  if (onScreen && visit.isOpening && (firstNewId !== undefined || hasCaughtUp))
    setVisit({ ...visit, isOpening: false, firstNewId: firstNewId ?? visit.firstNewId });

  const readThrough = useRef(0);
  const canRead = currentAccountId !== null && syncStatus !== "upgrade-required";
  useEffect(() => {
    if (!update || !onScreen || !hasCaughtUp || !commentsKnown || !canRead) return;
    // A row that comes back after a refusal is not sent again.
    if (update.through <= readThrough.current) return;
    readThrough.current = update.through;
    void markTaskUpdatesReadOptimistically(session, [update]).confirmed.catch(() => undefined);
  }, [session, update, onScreen, hasCaughtUp, commentsKnown, canRead]);

  return { firstNewId: visit.firstNewId, mayLeadToNew: visit.isFirst && !hasStarted };
}
