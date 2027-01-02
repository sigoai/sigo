import { useLocation, useRouter } from "@tanstack/react-router";
import { useLayoutEffect } from "react";
import { z } from "zod";

const listPosition = z.object({
  workspaceId: z.string(),
  view: z.string(),
  label: z.string().optional(),
  status: z.string().optional(),
  left: z.number().nonnegative(),
  top: z.number().nonnegative(),
});
type ListPosition = z.infer<typeof listPosition>;

declare module "@tanstack/react-router" {
  interface HistoryState {
    taskList?: ListPosition | undefined;
  }
}

export function useTaskListPosition(workspaceId: string) {
  const position = useLocation({
    select: ({ state }) => listPosition.safeParse(state.taskList).data,
  });
  return position?.workspaceId === workspaceId ? position : undefined;
}

function scroller() {
  return document.querySelector<HTMLElement>(
    '[data-slot="task-kanban-scroll"], [aria-label="Task groups"]',
  );
}

/** Capture the scroller only on departure. Back and Forward each keep their own position. */
export function useTaskListHistory(workspaceId: string, view: string, projectId?: string) {
  const { history } = useRouter();
  const position = useTaskListPosition(workspaceId);
  useLayoutEffect(() => {
    if (projectId || !position || position.view !== view) return;
    scroller()?.scrollTo(position.left, position.top);
  }, [position, projectId, view]);

  return () => {
    if (projectId) return;
    const element = scroller();
    const { href, state } = history.location;
    const taskList = {
      workspaceId,
      view,
      left: element?.scrollLeft ?? 0,
      top: element?.scrollTop ?? 0,
    };
    history.replace(href, { ...state, taskList });
    // Commit the replacement before the router queues the Task push in this same event.
    history.flush();
  };
}
