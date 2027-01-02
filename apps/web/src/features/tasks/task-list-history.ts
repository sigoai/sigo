import { useLocation, useRouter } from "@tanstack/react-router";
import { useLayoutEffect } from "react";
import { z } from "zod";

const findScope = z.object({
  /** The Tasks are shown that only their description holds. */
  descriptions: z.boolean().optional(),
  /** The filters of `All tasks` are set aside, because `N more in All tasks` counted without them. */
  everyTask: z.boolean().optional(),
});
/** Where `Find in view` looks besides the View. A history entry keeps it for a reload and the way back from a Task. */
export type TaskFindScope = z.infer<typeof findScope>;

const listPosition = z.object({
  workspaceId: z.string(),
  view: z.string(),
  label: z.string().optional(),
  status: z.string().optional(),
  find: z.string().optional(),
  findScope: findScope.optional(),
  /** The result of the find that was active. */
  result: z.string().optional(),
  left: z.number().nonnegative(),
  top: z.number().nonnegative(),
});
export type ListPosition = z.infer<typeof listPosition>;

declare module "@tanstack/react-router" {
  interface HistoryState {
    taskList?: ListPosition | undefined;
    taskFind?: TaskFindScope | undefined;
  }
}

export function useTaskListPosition(workspaceId: string) {
  const position = useLocation({
    select: ({ state }) => listPosition.safeParse(state.taskList).data,
  });
  return position?.workspaceId === workspaceId ? position : undefined;
}

export function useTaskFindScope(): TaskFindScope | undefined {
  return useLocation({ select: ({ state }) => findScope.safeParse(state.taskFind).data });
}

function scroller() {
  return document.querySelector<HTMLElement>(
    '[data-slot="task-kanban-scroll"], [aria-label="Task groups"]',
  );
}

/** Capture the scroller only on departure. Back and Forward each keep their own position. */
export function useTaskListHistory(position: ListPosition | undefined, view: string) {
  useLayoutEffect(() => {
    if (!position || position.view !== view) return;
    scroller()?.scrollTo(position.left, position.top);
  }, [position, view]);
}

export function useTaskListCapture(workspaceId: string) {
  const { history } = useRouter();
  return (view: string, find: string, result: string | undefined) => {
    const element = scroller();
    const { href, state } = history.location;
    const taskList = {
      workspaceId,
      view,
      ...(find && { find, findScope: state.taskFind, result }),
      left: element?.scrollLeft ?? 0,
      top: element?.scrollTop ?? 0,
    };
    history.replace(href, { ...state, taskList });
    // Commit the replacement before the router queues the Task push in this same event.
    history.flush();
  };
}
